'use strict';

// The seeds of the chat card rules on real PostgreSQL: a clean first run, and a rule code that is already taken.
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { runMigrations } = require('../../db/migrate');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const SEEDS = {
    '525_chat_event_card_rules': ['chat_card_booking_changed', 'chat_card_kitchen_ready', 'chat_card_unseen_task'],
    '528_chat_cleaning_card_rule': ['chat_card_cleaning'],
    '530_chat_personal_card_rules': ['chat_personal_deposit', 'chat_personal_shift_start'],
    '533_chat_daily_card_rules': ['chat_daily_handover', 'chat_daily_summary'],
    '537_chat_event_finish_rules': ['chat_card_feedback', 'chat_event_archive'],
    '540_schedule_wishes_rule': ['chat_personal_schedule_wishes']
};

test('seeds of the chat card rules', { skip: !enabled }, async t => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
    t.after(() => pool.end());
    const rules = async (db = pool) => (await db.query('SELECT * FROM rule_definitions ORDER BY code')).rows;

    for (const [version, codes] of Object.entries(SEEDS)) {
        const sql = fs.readFileSync(path.join(__dirname, '../../db/migrations', version + '.sql'), 'utf8');
        await t.test(version + ': the first run adds disabled rules, a taken code stops it and changes nothing', async () => {
            const db = await pool.connect();
            try {
                await db.query('BEGIN');
                await db.query('DELETE FROM rule_definitions WHERE code = ANY($1)', [codes]);
                const others = await rules(db);
                await db.query(sql);
                const after = await rules(db);
                const added = after.filter(rule => codes.includes(rule.code));
                assert.deepEqual(added.map(rule => [rule.code, rule.is_active]), codes.map(code => [code, false]));
                assert.deepEqual(after.filter(rule => !codes.includes(rule.code)), others);

                for (const taken of codes) {
                    await db.query('DELETE FROM rule_definitions WHERE code = ANY($1) AND code <> $2', [codes, taken]);
                    await db.query("UPDATE rule_definitions SET is_active = true, name = 'SYNTHETIC own rule' WHERE code = $1", [taken]);
                    const before = await rules(db);
                    await db.query('SAVEPOINT taken');
                    await assert.rejects(db.query(sql), error => error.code === '23505' && error.message.startsWith(`Migration ${version.slice(0, 3)} stopped`));
                    await db.query('ROLLBACK TO SAVEPOINT taken');
                    assert.deepEqual(await rules(db), before);
                    await db.query('DELETE FROM rule_definitions WHERE code = ANY($1)', [codes]);
                    await db.query(sql);
                }
            } finally {
                await db.query('ROLLBACK');
                db.release();
            }
        });
    }

    await t.test('the migration runner stops at a taken code and finishes once the code is free', async () => {
        const version = '540_schedule_wishes_rule';
        const [code] = SEEDS[version];
        const applied = async () => (await pool.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version])).rowCount;
        await pool.query('DELETE FROM schema_migrations WHERE version = $1', [version]);
        const before = await rules();
        await assert.rejects(runMigrations(pool), /Migration 540 stopped/);
        assert.equal(await applied(), 0);
        assert.deepEqual(await rules(), before);
        await pool.query('DELETE FROM rule_definitions WHERE code = $1', [code]);
        assert.deepEqual(await runMigrations(pool), [version]);
        assert.equal(await applied(), 1);
        assert.equal((await rules()).find(rule => rule.code === code).is_active, false);
    });
});
