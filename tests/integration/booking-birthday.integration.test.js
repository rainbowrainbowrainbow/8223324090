'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

test('birthday reminders follow confirmed booking IDs, Kyiv time and cancellation', {
    skip: !process.env.TEST_DATABASE_URL
}, async () => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Client({ connectionString: target.url.toString(), ssl: false });
    await db.connect();
    try {
        await db.query(`BEGIN;
            CREATE SCHEMA birthday_test;
            SET LOCAL search_path TO birthday_test;
            SET LOCAL TIME ZONE 'America/New_York';
            CREATE TABLE bookings(id text PRIMARY KEY, status text, business_context text DEFAULT 'event_genix',
                skip_notification boolean DEFAULT false, linked_to text, date text DEFAULT '2099-01-12',
                time text DEFAULT '12:00', label text DEFAULT 'Test', program_name text DEFAULT 'День народження');
            CREATE TABLE announcements(id serial PRIMARY KEY,title text,text_content text,created_by text,
                announcement_type text, schedule_type text, scheduled_at timestamp, status text, priority int,
                voice_url text,tts_generated boolean,updated_at timestamptz,deleted_at timestamptz);
            INSERT INTO announcements(created_by,announcement_type,status,title)
                VALUES('booking_auto','birthday','scheduled','Legacy');
        `);
        const migration = readFileSync(join(__dirname, '../../db/migrations/506_booking_birthday.sql'), 'utf8');
        await db.query(migration);
        await db.query(migration);
        const scheduled = async () => (await db.query(`
            SELECT booking_id,scheduled_at::text AS due FROM announcements
            WHERE status='scheduled' AND booking_id IS NOT NULL ORDER BY booking_id`)).rows;
        await db.query(`INSERT INTO bookings(id,status,skip_notification,linked_to) VALUES
            ('test','preliminary',false,NULL),('child','confirmed',false,'test'),('qa','confirmed',true,NULL)`);
        assert.deepEqual(await scheduled(), []);
        await db.query("UPDATE bookings SET status='confirmed' WHERE id='test'");
        assert.deepEqual(await scheduled(), [{ booking_id: 'test', due: '2099-01-12 09:55:00' }]);
        await db.query("UPDATE bookings SET date='2099-01-13',time='14:00' WHERE id='test'");
        assert.deepEqual(await scheduled(), [{ booking_id: 'test', due: '2099-01-13 11:55:00' }]);
        await db.query("UPDATE bookings SET status='preliminary' WHERE id='test'");
        assert.deepEqual(await scheduled(), []);
        await db.query("UPDATE bookings SET status='confirmed' WHERE id='test'");
        assert.equal((await scheduled()).length, 1);
        await db.query("UPDATE bookings SET status='cancelled' WHERE id='test'");
        assert.deepEqual(await scheduled(), []);
        await db.query("INSERT INTO bookings(id,status) VALUES ('removed','confirmed'); DELETE FROM bookings WHERE id='removed'");
        assert.deepEqual(await scheduled(), []);
        const { rows } = await db.query("SELECT title FROM announcements WHERE status='scheduled'");
        assert.deepEqual(rows, [{ title: 'Legacy' }]);
    } finally {
        await db.query('ROLLBACK');
        await db.end();
    }
});
