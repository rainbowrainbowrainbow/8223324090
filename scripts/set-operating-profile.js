#!/usr/bin/env node
'use strict';

/**
 * Turns the agency mode of a prepared clean copy on or off (docs/specs/agency-mode.md).
 * Usage: DATABASE_URL=... npm run operating-profile:set -- --database=<name> --profile=agency|venue
 * A running application notices the change within a minute after the next page is opened.
 */
const { PROFILE_KEY, PROFILES, profileValue } = require('../services/operatingProfile');

async function main() {
    const option = name => (process.argv.find(arg => arg.startsWith(`--${name}=`)) || '').slice(name.length + 3).trim();
    const database = option('database');
    const profile = option('profile');
    if (!database) throw new Error('Name the database: --database=<name>');
    if (!PROFILES.includes(profile)) throw new Error(`Name the profile: --profile=${PROFILES.join('|')}`);
    const { pool } = require('../db');
    try {
        const { rows: [target] } = await pool.query('SELECT current_database() AS name');
        if (target.name !== database) throw new Error(`Connected to "${target.name}", but --database names "${database}"`);
        // Only a prepared clean copy has the row; the first business's database is refused.
        const { rowCount } = await pool.query(
            `INSERT INTO settings (key, value)
             SELECT $1, $2 FROM settings WHERE key = 'installation_profile' AND value = 'clean'
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [PROFILE_KEY, profileValue(profile)]);
        if (!rowCount) throw new Error(`"${database}" is not a prepared clean copy`);
        console.log(`"${database}" now works as: ${profile}`);
    } finally {
        await pool.end();
    }
}

main().catch(error => {
    console.error(`Nothing was changed: ${error.message}`);
    process.exitCode = 1;
});
