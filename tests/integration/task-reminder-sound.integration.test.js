'use strict';

// Real-PostgreSQL contract for the in-CRM reminder signal. tasks.remind_at is a zone-less TIMESTAMP
// that holds UTC clock time (writers send UTC ISO strings); the claim query must read it as UTC.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

test('chat reminder rings once at its real due time (UTC storage, no Kyiv offset)', {
    skip: process.env.RUN_TASK_REMINDER_SOUND_INTEGRATION !== 'true'
}, async () => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL || process.env.TEST_DATABASE_URL);
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const { createChatReminderTask } = require('../../routes/chat');
    const { checkTaskReminderSounds } = require('../../services/taskReminderSound');
    const created = [];
    try {
        const suffix = randomBytes(4).toString('hex');
        const { rows: [user] } = await pool.query(`INSERT INTO users (username, name, password_hash, role)
            VALUES ($1, 'Reminder fixture', 'unused-fixture', 'animator') RETURNING id`, [`rem_${suffix}`]);
        const makeReminder = async (messageId, remindAt) => {
            const res = await createChatReminderTask({
                pool,
                message: { id: messageId, channel_id: 1, content: `reminder ${suffix}` },
                user: { id: user.id, username: `rem_${suffix}` },
                remindAtIso: remindAt.toISOString()
            });
            created.push(res.taskId);
            return res.taskId;
        };
        const sent = [];
        const run = async () => {
            sent.length = 0;
            await checkTaskReminderSounds({ dbPool: pool, send: async (uid, type, payload) => { sent.push({ uid, type, payload }); } });
            return sent.filter(s => created.includes(s.payload.task.id));
        };

        // The stored clock time is the UTC instant, not shifted by the DB session zone or Kyiv.
        const inOneHour = await makeReminder(910000001, new Date(Date.now() + 60 * 60 * 1000));
        const { rows: [stored] } = await pool.query(
            `SELECT EXTRACT(EPOCH FROM (remind_at - (NOW() AT TIME ZONE 'UTC'))) AS secs FROM tasks WHERE id = $1`, [inOneHour]);
        assert.ok(Math.abs(Number(stored.secs) - 3600) < 120, `remind_at must be ~+1h in UTC clock time, got ${stored.secs}s`);

        // +1 h reminder: not due now (a Kyiv reading would make it 1-2 h in the past or future).
        assert.deepEqual(await run(), []);

        // Short reminder: due in ~2s, must ring (the Kyiv reading put it in the past and skipped it forever).
        const short = await makeReminder(910000002, new Date(Date.now() + 2000));
        assert.deepEqual(await run(), []);
        await new Promise(resolve => setTimeout(resolve, 2500));
        const first = await run();
        assert.equal(first.length, 1);
        assert.equal(first[0].payload.task.id, short);
        assert.equal(first[0].type, 'task:reminder');
        assert.match(first[0].payload.notificationId, new RegExp(`^reminder:${short}:\\d{13}$`));
        assert.deepEqual(await run(), [], 'must not be claimed a second time');

        // The +1 h reminder rings once when its time arrives: move it to 1 minute ago (UTC clock time).
        await pool.query(`UPDATE tasks SET remind_at = (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 minute' WHERE id = $1`, [inOneHour]);
        const due = await run();
        assert.equal(due.length, 1);
        assert.equal(due[0].payload.task.id, inOneHour);
        assert.deepEqual(await run(), []);

        // A snooze in the future (UTC clock time) suppresses the signal; re-arming remind_at rings again after it ends.
        const snoozed = await makeReminder(910000003, new Date(Date.now() - 60 * 1000));
        await pool.query(`UPDATE tasks SET snoozed_until = (NOW() AT TIME ZONE 'UTC') + INTERVAL '1 hour' WHERE id = $1`, [snoozed]);
        assert.deepEqual(await run(), []);
        await pool.query(`UPDATE tasks SET snoozed_until = (NOW() AT TIME ZONE 'UTC') - INTERVAL '1 minute' WHERE id = $1`, [snoozed]);
        assert.equal((await run()).length, 1);
    } finally {
        if (created.length) {
            await pool.query('DELETE FROM task_logs WHERE task_id = ANY($1::int[])', [created]).catch(() => {});
            await pool.query('DELETE FROM tasks WHERE id = ANY($1::int[])', [created]).catch(() => {});
        }
        await pool.end();
    }
});
