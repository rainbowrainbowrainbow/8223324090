#!/usr/bin/env node
'use strict';

/**
 * Prepares a new, empty database for a separate copy of the CRM: the full schema,
 * neutral reference data, the company and its first owner, without the first business's data.
 * It never touches a database that already holds anything.
 *
 * Usage (see docs/specs/clean-start.md):
 *   DATABASE_URL=... BOOTSTRAP_CREATOR_USERNAME=... BOOTSTRAP_CREATOR_PASSWORD=...
 *   BOOTSTRAP_CREATOR_NAME=... npm run clean-install:prepare -- --database=<name> --company="<name>"
 *   [--profile=agency]   a mobile party agency without its own venue (docs/specs/agency-mode.md)
 */
const bcrypt = require('bcryptjs');
const { getBootstrapCreator } = require('../db/userSeedPolicy');
const { PROFILES } = require('../services/operatingProfile');

const MIN_PASSWORD_LENGTH = 12;
const MAX_COMPANY_LENGTH = 80; // businesses.short_label

function readOptions(argv, env) {
    const option = name => (argv.find(arg => arg.startsWith(`--${name}=`)) || '').slice(name.length + 3).trim();
    const database = option('database');
    const company = option('company');
    const profile = option('profile') || 'venue';
    if (!database) throw new Error('Name the new database: --database=<name>');
    if (!company || company.length > MAX_COMPANY_LENGTH) {
        throw new Error(`Name the company, up to ${MAX_COMPANY_LENGTH} characters: --company="<name>"`);
    }
    if (!PROFILES.includes(profile)) throw new Error(`Unknown --profile=${profile}. Use ${PROFILES.join(' or ')}`);
    if (env.FRONTLINE_PILOT_MODE) throw new Error('A clean copy cannot be prepared in pilot mode');
    const owner = getBootstrapCreator(env);
    if (!owner.enabled) {
        throw new Error(owner.error || 'Set BOOTSTRAP_CREATOR_USERNAME, BOOTSTRAP_CREATOR_PASSWORD and BOOTSTRAP_CREATOR_NAME');
    }
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(owner.username) || ['guardian', 'system', 'openclaw'].includes(owner.username.toLowerCase())) {
        throw new Error('BOOTSTRAP_CREATOR_USERNAME must be 3-50 latin letters, digits, dots, dashes or underscores, and not a system name');
    }
    if (owner.password.length < MIN_PASSWORD_LENGTH) {
        throw new Error(`BOOTSTRAP_CREATOR_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    return { database, company, owner, profile };
}

async function main() {
    const { database, company, owner, profile } = readOptions(process.argv.slice(2), process.env);
    // Loaded after validation: requiring db creates the connection pool.
    const { pool, initDatabase } = require('../db');
    const { runMigrations } = require('../db/migrate');
    const { lockSchemaMigrations, unlockSchemaMigrations } = require('../services/backupSchemaLock');
    const { beginCleanInstall, finishCleanInstall } = require('../db/cleanInstall');

    const client = await pool.connect();
    let locked = false;
    try {
        const { rows: [target] } = await client.query('SELECT current_database() AS name');
        if (target.name !== database) {
            throw new Error(`Connected to "${target.name}", but --database names "${database}". Nothing was changed.`);
        }
        // The same lock as normal startup: an application started meanwhile waits for the result.
        await lockSchemaMigrations(client);
        locked = true;
        await beginCleanInstall(client);
        await initDatabase();
        await runMigrations(pool, { schemaLockAlreadyHeld: true });
        await initDatabase();
        const passwordHash = await bcrypt.hash(owner.password, 10);
        const result = await finishCleanInstall(client, { owner: { ...owner, passwordHash }, company, profile });
        console.log(`Clean copy is ready in "${database}": ${result.clearedTables} tables cleared, owner "${owner.username}" created.`);
    } finally {
        if (locked) await unlockSchemaMigrations(client).catch(() => {});
        client.release();
        await pool.end();
    }
}

if (require.main === module) {
    main().catch(error => {
        console.error(`Clean copy was not prepared: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { readOptions };
