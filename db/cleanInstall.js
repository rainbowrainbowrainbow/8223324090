'use strict';

/**
 * Clean start for a new, separate copy of the CRM.
 *
 * The `installation_profile` settings row exists only in a database created by
 * scripts/prepare-clean-install.js. Databases without it start as before.
 */
const { KEEP, ADJUST, CLEAR } = require('../config/cleanInstallTables');
const { DEFAULT_BUSINESS_CONTEXT, businessContextCatalog } = require('../services/businessContext');
const { COMPANY_KEY, newCompanyCardValue } = require('../services/companyCard');
const { PROFILE_KEY, profileValue } = require('../services/operatingProfile');

const SETTING_KEY = 'installation_profile';
const PREPARING = 'clean:preparing';
const READY = 'clean';

// Only the process that began the preparation may run startup on an unfinished copy.
let preparingHere = false;
const isPreparingHere = () => preparingHere;

function cleanInstallError(code, message) {
    return Object.assign(new Error(message), { code });
}

async function readInstallationProfile(db) {
    const { rows } = await db.query('SELECT value FROM settings WHERE key = $1', [SETTING_KEY]);
    return rows[0] ? String(rows[0].value) : null;
}

/** Any user-created relation, routine or type counts: only a database nobody has started is empty. */
async function listExistingObjects(db) {
    const { rows } = await db.query(`
        WITH objects AS (
            SELECT 'pg_class'::regclass AS classid, c.oid, n.nspname, c.relname AS name
              FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
            UNION ALL
            SELECT 'pg_proc'::regclass, p.oid, n.nspname, p.proname
              FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            UNION ALL
            SELECT 'pg_type'::regclass, t.oid, n.nspname, t.typname
              FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
             WHERE t.typtype IN ('e', 'd')
        )
        SELECT o.nspname || '.' || o.name AS name
          FROM objects o
         WHERE o.nspname <> 'information_schema' AND o.nspname NOT LIKE 'pg\\_%'
           AND NOT EXISTS (
               SELECT 1 FROM pg_depend d
                WHERE d.classid = o.classid AND d.objid = o.oid AND d.deptype = 'e')
         ORDER BY 1`);
    return rows.map(row => row.name);
}

async function assertEmptyDatabase(db) {
    const existing = await listExistingObjects(db);
    if (existing.length) {
        throw cleanInstallError('CLEAN_INSTALL_DATABASE_NOT_EMPTY',
            `The database is not empty: ${existing.length} objects exist, for example ${existing.slice(0, 3).join(', ')}. `
            + 'Nothing was changed. Create a new empty database for a new copy.');
    }
}

/** Creates the marker in the same transaction that proves the database is empty. */
async function beginCleanInstall(client) {
    await client.query('BEGIN');
    try {
        await assertEmptyDatabase(client);
        await client.query('CREATE TABLE settings (key VARCHAR(100) PRIMARY KEY, value TEXT)');
        await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [SETTING_KEY, PREPARING]);
        await client.query('COMMIT');
        preparingHere = true;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    }
}

const quote = name => `"${name.replace(/"/g, '""')}"`;

async function listFilledTables(client) {
    const { rows } = await client.query(
        "SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY 1");
    const { rows: filled } = await client.query(rows
        .map(({ name }) => `SELECT '${name.replace(/'/g, "''")}' AS name WHERE EXISTS (SELECT 1 FROM public.${quote(name)})`)
        .join(' UNION ALL '));
    return filled.map(row => row.name).sort();
}

function assertClassified(tables) {
    const known = new Set([...KEEP, ...Object.keys(ADJUST), ...CLEAR]);
    const unknown = tables.filter(name => !known.has(name));
    if (unknown.length) {
        throw cleanInstallError('CLEAN_INSTALL_TABLE_UNCLASSIFIED',
            `Tables with rows are missing from config/cleanInstallTables.js: ${unknown.join(', ')}`);
    }
}

/** TRUNCATE needs every referencing table in the same statement; a kept one there is a policy mistake. */
async function expandWithReferencingTables(client, tables) {
    const { rows } = await client.query(`
        SELECT DISTINCT c.relname AS child, p.relname AS parent
          FROM pg_constraint f
          JOIN pg_class c ON c.oid = f.conrelid
          JOIN pg_class p ON p.oid = f.confrelid
         WHERE f.contype = 'f' AND f.connamespace = 'public'::regnamespace`);
    const result = new Set(tables);
    for (const parent of result) {
        for (const row of rows) if (row.parent === parent) result.add(row.child);
    }
    const kept = [...KEEP, ...Object.keys(ADJUST)].filter(name => result.has(name));
    if (kept.length) {
        throw cleanInstallError('CLEAN_INSTALL_KEPT_TABLE_REFERENCES_CLEARED',
            `Kept tables reference cleared ones: ${kept.join(', ')}`);
    }
    return [...result].sort();
}

/**
 * Chat, HR and training open only for a member of a registered business, so the copy gets
 * its company at once (the API's own bootstrap would also add a second, foreign business).
 */
async function createCompany(client, company, ownerId) {
    const { rows: [organization] } = await client.query(
        `INSERT INTO organizations (slug, name, created_by_user_id) VALUES ('company', $1, $2) RETURNING id`,
        [company, ownerId]);
    await client.query(
        `INSERT INTO organization_memberships (organization_id, user_id, role, created_by_user_id)
         VALUES ($1, $2, 'owner', $2)`,
        [organization.id, ownerId]);
    const { modules } = businessContextCatalog().find(item => item.key === DEFAULT_BUSINESS_CONTEXT);
    const { rows: [business] } = await client.query(
        `INSERT INTO businesses (organization_id, context_key, label, short_label, access_mode, modules, created_by_user_id)
         VALUES ($1, $2, $3, $3, 'membership', $4::jsonb, $5) RETURNING id`,
        [organization.id, DEFAULT_BUSINESS_CONTEXT, company, JSON.stringify(modules), ownerId]);
    await client.query(
        `INSERT INTO business_memberships (business_id, organization_id, user_id, role, is_default, created_by_user_id)
         VALUES ($1, $2, $3, 'creator', TRUE, $3)`,
        [business.id, organization.id, ownerId]);
}

/** Removes the first business's rows, adds the company with its owner and marks the copy ready, all or nothing. */
async function finishCleanInstall(client, { owner, company, profile = 'venue' }) {
    await client.query('BEGIN');
    try {
        if (await readInstallationProfile(client) !== PREPARING) {
            throw cleanInstallError('CLEAN_INSTALL_NOT_PREPARING', 'This database is not being prepared as a clean copy');
        }
        const filled = await listFilledTables(client);
        assertClassified(filled);
        const cleared = await expandWithReferencingTables(client, CLEAR.filter(name => filled.includes(name)));
        await client.query(`TRUNCATE TABLE ${cleared.map(name => `public.${quote(name)}`).join(', ')} RESTART IDENTITY`);
        for (const statements of Object.values(ADJUST)) {
            for (const statement of statements) await client.query(statement);
        }

        const { rows: [created] } = await client.query(
            `INSERT INTO users (username, password_hash, role, name, business_contexts, default_business_context)
             VALUES ($1, $2, 'creator', $3, ARRAY[$4::text], $4) RETURNING id`,
            [owner.username, owner.passwordHash, owner.name, DEFAULT_BUSINESS_CONTEXT]);
        await createCompany(client, company, created.id);
        // Without this record the copy would show the details of the business the CRM was made for.
        await client.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
            [COMPANY_KEY, newCompanyCardValue(company)]);
        if (profile !== 'venue') {
            await client.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [PROFILE_KEY, profileValue(profile)]);
        }
        await client.query(
            `INSERT INTO chat_channel_members (channel_id, user_id)
             SELECT channel.id, member.id FROM chat_channels channel
              CROSS JOIN users member
              WHERE channel.is_default = TRUE AND (member.id = $1 OR member.username = 'guardian')`,
            [created.id]);
        await client.query('UPDATE settings SET value = $2 WHERE key = $1', [SETTING_KEY, READY]);
        await client.query('COMMIT');
        preparingHere = false;
        return { clearedTables: CLEAR.filter(name => filled.includes(name)).length, ownerId: created.id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    }
}

module.exports = {
    SETTING_KEY,
    PREPARING,
    READY,
    isPreparingHere,
    readInstallationProfile,
    assertEmptyDatabase,
    beginCleanInstall,
    listFilledTables,
    finishCleanInstall
};
