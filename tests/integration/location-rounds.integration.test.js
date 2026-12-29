'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');
const { runLocationRoundScenario } = require('../helpers/location-rounds-scenario');

test('location rounds: one task a day, shared items, place check, damaged and replaced codes', {
    skip: process.env.RUN_LOCATION_ROUNDS_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL || process.env.TEST_DATABASE_URL);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    try {
        await runLocationRoundScenario(pool);
    } finally {
        await pool.end();
    }
});
