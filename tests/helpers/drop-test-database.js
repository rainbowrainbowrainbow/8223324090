'use strict';

const { setTimeout: delay } = require('node:timers/promises');

/**
 * Removes a disposable database after its pools were closed.
 *
 * `pool.end()` resolves before PostgreSQL has closed the sessions. DROP DATABASE ... WITH (FORCE) right after it
 * terminates such a session, and the closing client reports "terminating connection due to administrator command"
 * as an uncaught error: every check is green and the file still fails. So wait for the sessions first; FORCE stays
 * only for a session left by a killed process.
 */
async function dropTestDatabase(admin, name, { waitMs = 10_000 } = {}) {
    if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error('Unexpected disposable database name');
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
        const { rows } = await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1 LIMIT 1', [name]);
        if (!rows.length) break;
        await delay(25);
    }
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
}

module.exports = { dropTestDatabase };
