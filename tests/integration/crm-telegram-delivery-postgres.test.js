'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { createNotificationDelivery } = require('../../services/crmNotificationDelivery');
const { createTelegramDeliveryTransport } = require('../../services/crmTelegramDeliveryTransport');
const outbox = require('../../services/notificationOutbox');

describe('CRM Telegram transport on runner-owned disposable PostgreSQL', {
    skip: process.env.RUN_CRM_TELEGRAM_DELIVERY_POSTGRES !== 'true'
}, () => {
    let pool, actor, originalFetch;
    const taskIds = [], runId = 'telegram_ci_' + randomUUID().slice(0, 8);
    before(async () => {
        const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env);
        assert.equal(target.isLocal, true); assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
        assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
        // The canonical parent holds the database lock around schema startup,
        // this test and cleanup. Do not acquire it again from a child process.
        pool = new Pool({ connectionString: target.url.toString(), ssl: false, max: 3, connectionTimeoutMillis: 5000 });
        actor = (await pool.query(`INSERT INTO users (username,password_hash,role,name)
            VALUES ($1,'not-a-login-hash','manager','Synthetic Telegram test') RETURNING id`, [runId])).rows[0];
        originalFetch = global.fetch;
        global.fetch = async () => { throw new Error('Real HTTP is forbidden in Telegram PostgreSQL verification'); };
    });
    after(async () => {
        if (originalFetch) global.fetch = originalFetch;
        if (!pool) return;
        try {
            await pool.query('DELETE FROM notification_outbox WHERE task_id=ANY($1::int[])', [taskIds]);
            await pool.query('DELETE FROM tasks WHERE id=ANY($1::int[])', [taskIds]);
            if (actor) await pool.query('DELETE FROM users WHERE id=$1', [actor.id]);
        } finally { await pool.end(); }
    });
    async function event() {
        const task = (await pool.query(`INSERT INTO tasks (title,status,owner_user_id,business_context)
            VALUES ($1,'todo',$2,'event_genix') RETURNING *`, [runId, actor.id])).rows[0];
        taskIds.push(task.id);
        return (await outbox.createNotificationOutboxEvent({ task, eventType: 'task_created' }, { pool })).event;
    }
    function delivery(item, fetch) {
        const transport = createTelegramDeliveryTransport({ token: '123456:synthetic_token_not_a_real_secret',
            renderMessage: () => ({ text: 'Synthetic notification' }), fetch });
        return createNotificationDelivery({ pool, transport,
            resolveRecipient: async () => ({ ownerUserId: actor.id, chatId: '123456789' }),
            env: { CRM_TASK_DELIVERY_ENABLED: 'true', CRM_TASK_DELIVERY_CUTOVER_CONFIRMED: 'true',
                CRM_TASK_DELIVERY_NOT_BEFORE: new Date(Date.now() - 60000).toISOString(),
                CRM_TASK_DELIVERY_APPROVED_EVENT_IDS: item.event_id } });
    }
    const input = item => ({ eventId: item.event_id, businessContext: 'event_genix', confirmed: true });

    it('honors the provider cooldown and refuses an early claim after one definite rejection', async () => {
        const item = await event(); let calls = 0;
        const send = delivery(item, async () => { calls++; return new Response(JSON.stringify({ ok: false,
            error_code: 429, parameters: { retry_after: 900 } }), { status: 429 }); });
        assert.equal((await send(input(item))).status, 'retry_scheduled');
        const state = (await pool.query(`SELECT status,attempts,EXTRACT(EPOCH FROM available_at-updated_at)::float AS delay
            FROM notification_outbox WHERE event_id=$1`, [item.event_id])).rows[0];
        assert.equal(state.status, 'failed'); assert.equal(state.attempts, 1);
        assert.ok(state.delay >= 900 && state.delay < 901);
        await assert.rejects(outbox.claimNotificationOutboxEvent(item.event_id, { workerId: 'too-early' }, { pool }),
            { code: 'OUTBOX_EVENT_NOT_AVAILABLE' });
        assert.equal(calls, 1);
    });
    it('retains legacy backoff and refuses malformed provider delays without changing a claim', async () => {
        const item = await event();
        await outbox.claimNotificationOutboxEvent(item.event_id, { workerId: 'synthetic-delay-test' }, { pool });
        for (const retryAfterSeconds of [-1, 0.5, 86401, '900']) {
            await assert.rejects(outbox.failNotificationOutboxEvent(item.event_id,
                { workerId: 'synthetic-delay-test', retryAfterSeconds }, { pool }), { code: 'OUTBOX_RETRY_DELAY_INVALID' });
        }
        assert.equal((await outbox.findNotificationOutboxEventByEventId(item.event_id, { pool })).status, 'claimed');
        await outbox.failNotificationOutboxEvent(item.event_id, { workerId: 'synthetic-delay-test' }, { pool });
        const state = (await pool.query(`SELECT EXTRACT(EPOCH FROM available_at-updated_at)::float AS delay
            FROM notification_outbox WHERE event_id=$1`, [item.event_id])).rows[0];
        assert.ok(state.delay >= 60 && state.delay < 61);
    });
    it('persists an ambiguous send hold across repeated calls and acknowledges a known receipt once', async () => {
        const uncertain = await event(); let unknownCalls = 0;
        const sendUnknown = delivery(uncertain, async () => { unknownCalls++; throw new Error('synthetic connection lost'); });
        await assert.rejects(sendUnknown(input(uncertain)), { code: 'CRM_DELIVERY_OUTCOME_UNKNOWN' });
        assert.equal((await outbox.findNotificationOutboxEventByEventId(uncertain.event_id, { pool })).status, 'dead_letter');
        await assert.rejects(sendUnknown(input(uncertain))); assert.equal(unknownCalls, 1);
        const known = await event(); let acceptedCalls = 0;
        const sendKnown = delivery(known, async () => { acceptedCalls++; return new Response(JSON.stringify({ ok: true,
            result: { message_id: 12, chat: { id: 123456789, type: 'private' } } })); });
        assert.equal((await sendKnown(input(known))).status, 'sent');
        assert.equal((await sendKnown(input(known))).status, 'already_sent'); assert.equal(acceptedCalls, 1);
    });
});
