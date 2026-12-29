'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = fs.readFileSync(path.resolve(__dirname, '../../scripts/provision-location-rounds-test.sql'), 'utf8');
const OWNER = " AND id = 4 AND username = 'Sergey'";

/** Runs the operator script for a disposable account: only the fixed owner pair is left out. */
async function provisionRounds(db, { id }) {
    const sql = SCRIPT.replace(OWNER, '');
    assert.notEqual(sql, SCRIPT);
    const { rows: [{ username }] } = await db.query('SELECT username FROM users WHERE id = $1', [id]);
    return db.query(sql, [id, username]);
}

/** Returns a disposable database to the moment before the script, for the next test file. */
async function removeProvisionedRounds(db) {
    await db.query("DELETE FROM chat_channels WHERE slug = 'location-rounds-test'");
    await db.query("DELETE FROM location_round_settings WHERE business_context = 'event_genix'");
    await db.query("DELETE FROM location_round_rules WHERE title = 'Ранковий обхід'");
    await db.query('DELETE FROM location_round_locations location WHERE NOT EXISTS (SELECT 1 FROM location_round_items WHERE location_id = location.id)');
    await db.query('DELETE FROM work_zones WHERE code IS NOT NULL');
}

module.exports = { SCRIPT, provisionRounds, removeProvisionedRounds };
