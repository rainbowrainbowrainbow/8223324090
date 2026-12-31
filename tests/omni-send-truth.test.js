const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../services/omni-hub',
        '../services/omni-accounts',
        '../services/omni-health',
        '../services/omni-sms-providers',
        '../services/websocket',
        '../services/telegram',
        '../services/omni-telegram-bridge',
        '../services/omni-viber',
        '../services/omni-sms',
        '../services/omni-facebook',
        '../services/omni-instagram',
        '../services/omni-whatsapp'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function loadHub(pool, providerMocks = {}) {
    clearModules();
    installMock('../db', { pool: pool || { query: async () => ({ rows: [] }) } });
    if (providerMocks.omniAccountStatus) {
        installMock('../services/omni-accounts', {
            getOmniAccountStatus: () => providerMocks.omniAccountStatus,
            getOmniAccountStatusAsync: async () => providerMocks.omniAccountStatus,
            getOmniUnavailableMessage: () => 'Fixture channel unavailable',
            getOmniUnavailableMessageAsync: async () => 'Fixture channel unavailable',
        });
    }
    installMock('../services/websocket', { broadcastBusinessEvent: async () => 0 });
    installMock('../services/telegram', { sendTelegramMessage: providerMocks.sendTelegramMessage || (async () => ({ ok: true, result: { message_id: 42 } })) });
    installMock('../services/omni-telegram-bridge', { sendTelegramBridgeMessage: providerMocks.sendTelegramBridgeMessage || (async () => null) });
    installMock('../services/omni-viber', { sendViber: providerMocks.sendViber || (async () => ({ success: true, messageToken: 43 })) });
    installMock('../services/omni-sms', { sendSMS: providerMocks.sendSMS || (async () => ({ success: true, messageId: 'sms-44' })) });
    installMock('../services/omni-facebook', { sendFacebook: providerMocks.sendFacebook || (async () => ({ success: true, messageId: 'fb-45' })) });
    installMock('../services/omni-instagram', { sendInstagram: providerMocks.sendInstagram || (async () => ({ success: true, messageId: 'ig-46' })) });
    installMock('../services/omni-whatsapp', {
        sendWhatsApp: providerMocks.sendWhatsApp || (async () => ({ success: true, messageId: 'wamid.out-47', messages: [{ id: 'wamid.out-47' }] })),
        sendWhatsAppTemplate: providerMocks.sendWhatsAppTemplate || (async () => ({ success: true, messageId: 'wamid.template-47', messages: [{ id: 'wamid.template-47' }] })),
        fetchApprovedWhatsAppTemplates: providerMocks.fetchApprovedWhatsAppTemplates || (async () => []),
        prepareWhatsAppTemplateRequest: providerMocks.prepareWhatsAppTemplateRequest || (async request => ({
            name: request.name,
            language: request.language,
            category: 'UTILITY',
            preview: 'Template preview',
            components: [],
        })),
        whatsappReplyWindowState: providerMocks.whatsappReplyWindowState || (() => ({ open: true })),
        WHATSAPP_REPLY_WINDOW_MS: 24 * 60 * 60 * 1000,
    });
    return require('../services/omni-hub');
}

function createManualSendPool(conversation) {
    const inserted = {
        id: 777,
        conversation_id: conversation.id,
        direction: 'outbound',
        sender_name: 'Manager',
        content: 'Привіт',
        content_type: 'text',
        ai_generated: false,
        meta: {},
        provider_message_id: null,
        delivery_status: null,
        delivery_error: null,
        send_attempted_at: null,
        provider_accepted_at: null,
        failed_at: null,
        created_at: '2099-05-13T10:00:00Z'
    };
    const state = {
        connectCalled: false,
        savedTruth: null,
        deliveryUpdates: [],
        conversationUpdates: [],
        replyExpectationUpdates: [],
        connectionStatusQueries: [],
        insertedMeta: null,
        prior: null,
    };
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
            if (text === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))') { assert.match(params[0], /omni-send/); return { rows: [] }; }
            if (/meta->>'clientRequestId'/i.test(text)) return { rows: state.prior ? [state.prior] : [] };
            if (/SELECT reply_expected_message_id FROM conversations|AS reply_expected_message_id FROM conversations/i.test(text)) {
                return { rows: [] };
            }
            if (/INSERT INTO conversation_messages/i.test(text)) {
                state.insertedMeta = JSON.parse(params[3]);
                state.prior = { ...inserted, sender_name: params[1], content: params[2], meta: state.insertedMeta };
                return { rows: [state.prior] };
            }
            if (/UPDATE conversations/i.test(text) && /last_outbound_at = NOW\(\)/i.test(text)) {
                state.conversationUpdates.push(text);
                return { rows: [] };
            }
            throw new Error(`Unexpected client query: ${text}`);
        },
        release: () => {}
    };

    return {
        state,
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (/FROM omni_provider_connections WHERE channel = \$1/i.test(text)) {
                const channel = String(params[0] || conversation.channel || 'telegram');
                const credentials = channel === 'whatsapp'
                    ? {
                        values: { phoneNumberId: '1234567890', wabaId: '9876543210' },
                        secrets: {
                            accessToken: 'EAAG_WHATSAPP_FIXTURE_TOKEN_1234567890',
                            appSecret: 'whatsapp_fixture_app_secret',
                            verifyToken: 'whatsapp_fixture_verify_token',
                        },
                        masks: {},
                    }
                    : {};
                state.connectionStatusQueries.push(channel);
                return {
                    rows: [{
                        channel,
                        provider_kind: channel === 'binotel' ? 'telephony' : 'bot',
                        status: channel === 'binotel' ? 'history_only' : 'connected',
                        credentials,
                        account_display_name: channel,
                        masked_identifier: channel,
                        send_enabled: channel !== 'binotel',
                        receive_enabled: true,
                        warning: null,
                        last_checked_at: '2099-05-13T09:59:00Z',
                        last_changed_at: '2099-05-13T09:58:00Z',
                        changed_by: 'Test Manager',
                        last_test_at: null,
                        last_test_status: null,
                        last_test_message: null
                    }]
                };
            }
            if (/SELECT \* FROM conversations WHERE id = \$1/i.test(text)) {
                return { rows: [conversation] };
            }
            if (/UPDATE conversation_messages/i.test(text) && /delivery_status/i.test(text)) {
                const sendTruth = JSON.parse(params[1]).sendTruth;
                const update = {
                    sendTruth,
                    providerMessageId: params[2],
                    deliveryStatus: params[3],
                    deliveryError: params[4],
                    sendAttempted: params[5],
                    providerAccepted: params[6],
                    failed: params[7]
                };
                state.savedTruth = sendTruth;
                state.deliveryUpdates.push(update);
                return {
                    rows: [{
                        ...inserted,
                        meta: { ...(state.insertedMeta || {}), sendTruth },
                        provider_message_id: update.providerMessageId,
                        delivery_status: update.deliveryStatus,
                        delivery_error: update.deliveryError,
                        send_attempted_at: update.sendAttempted ? '2099-05-13T10:00:01Z' : null,
                        provider_accepted_at: update.providerAccepted ? '2099-05-13T10:00:02Z' : null,
                        failed_at: update.failed ? '2099-05-13T10:00:03Z' : null
                    }]
                };
            }
            if (/UPDATE conversations/i.test(text) && /reply_expected = true/i.test(text)) {
                const update = {
                    conversationId: params[0],
                    messageId: params[1],
                    owner: params[2],
                    ownerUserId: params[3],
                    slaAt: params[4]
                };
                state.replyExpectationUpdates.push(update);
                return {
                    rows: [{
                        ...conversation,
                        reply_expected: true,
                        awaiting_reply_since: '2099-05-13T10:00:04Z',
                        reply_expected_message_id: update.messageId,
                        reply_owner: update.owner,
                        reply_owner_user_id: update.ownerUserId,
                        reply_sla_at: update.slaAt,
                        last_inbound_at: conversation.last_inbound_at || null
                    }]
                };
            }
            if (/FROM omni_channel_health WHERE business_context = \$1/i.test(text)) return { rows: [] };
            throw new Error(`Unexpected pool query: ${text}`);
        },
        connect: async () => {
            state.connectCalled = true;
            return client;
        }
    };
}

function createInboundPool() {
    const inserted = {
        id: 778,
        conversation_id: 901,
        direction: 'inbound',
        sender_name: 'Guest',
        content: 'Hello',
        content_type: 'text',
        media_url: null,
        external_message_id: 'in-1',
        ai_generated: false,
        read_at: null,
        meta: {},
        provider_message_id: null,
        delivery_status: null,
        delivery_error: null,
        send_attempted_at: null,
        provider_accepted_at: null,
        failed_at: null,
        created_at: '2099-05-13T10:00:00Z'
    };
    const state = {
        duplicateCheck: null,
        inboundUpdateSeen: false,
        insertMeta: null,
        replyClearSeen: false
    };
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
            if (text === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))') { assert.match(params[0], /^omni-message:\d+$/); return { rows: [] }; }
            if (/FROM conversation_messages/i.test(text) && /external_message_id = \$2/i.test(text)) {
                state.duplicateCheck = { conversationId: params[0], externalMessageId: params[1] };
                return { rows: [] };
            }
            if (/SELECT reply_expected_message_id FROM conversations|AS reply_expected_message_id FROM conversations/i.test(text)) {
                return { rows: [] };
            }
            if (/INSERT INTO conversation_messages/i.test(text)) {
                state.insertMeta = JSON.parse(params[6]);
                return { rows: [{ ...inserted, sender_name: params[1], content: params[2], meta: state.insertMeta }] };
            }
            if (/UPDATE conversations/i.test(text) && /last_inbound_at = NOW\(\)/i.test(text)) {
                state.inboundUpdateSeen = true;
                state.replyClearSeen = /reply_expected/i.test(text)
                    && /awaiting_reply_since/i.test(text)
                    && /reply_owner_user_id/i.test(text);
                return { rows: [] };
            }
            throw new Error(`Unexpected inbound client query: ${text}`);
        },
        release: () => {}
    };

    return {
        state,
        query: async () => ({ rows: [] }),
        connect: async () => client
    };
}

function createDuplicateInboundPool() {
    const existing = {
        id: 779,
        conversation_id: 901,
        direction: 'inbound',
        sender_name: 'Guest',
        content: 'Already saved',
        content_type: 'text',
        media_url: null,
        external_message_id: 'in-1',
        ai_generated: false,
        read_at: null,
        meta: { source: 'duplicate-test' },
        provider_message_id: null,
        delivery_status: null,
        delivery_error: null,
        send_attempted_at: null,
        provider_accepted_at: null,
        failed_at: null,
        created_at: '2099-05-13T10:00:00Z'
    };
    const state = { duplicateCheck: null, inserted: false, updatedConversation: false };
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
            if (text === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))') { assert.match(params[0], /^omni-message:\d+$/); return { rows: [] }; }
            if (/FROM conversation_messages/i.test(text) && /external_message_id = \$2/i.test(text)) {
                state.duplicateCheck = { conversationId: params[0], externalMessageId: params[1] };
                return { rows: [existing] };
            }
            if (/INSERT INTO conversation_messages/i.test(text)) {
                state.inserted = true;
                return { rows: [] };
            }
            if (/UPDATE conversations/i.test(text)) {
                state.updatedConversation = true;
                return { rows: [] };
            }
            throw new Error(`Unexpected duplicate inbound client query: ${text}`);
        },
        release: () => {}
    };

    return {
        state,
        query: async () => ({ rows: [] }),
        connect: async () => client
    };
}

function createBotMilestonePool() {
    const inserted = {
        id: 780,
        conversation_id: 902,
        direction: 'outbound',
        sender_name: 'Maysternya Bot',
        content: 'User started MASKA.',
        content_type: 'text',
        media_url: null,
        external_message_id: 'bot:mask_game_started:1530151619:test',
        ai_generated: false,
        read_at: null,
        meta: {},
        provider_message_id: null,
        delivery_status: null,
        delivery_error: null,
        send_attempted_at: null,
        provider_accepted_at: null,
        failed_at: null,
        created_at: '2099-05-13T10:00:00Z'
    };
    const state = {
        duplicateCheck: null,
        insertMeta: null,
        updatedConversationSql: null,
        providerSendTouched: false
    };
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
            if (text === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))') { assert.match(params[0], /^omni-message:\d+$/); return { rows: [] }; }
            if (/FROM conversation_messages/i.test(text) && /external_message_id = \$2/i.test(text)) {
                state.duplicateCheck = { conversationId: params[0], externalMessageId: params[1] };
                return { rows: [] };
            }
            if (/INSERT INTO conversation_messages/i.test(text)) {
                state.insertMeta = JSON.parse(params[6]);
                return {
                    rows: [{
                        ...inserted,
                        sender_name: params[1],
                        content: params[2],
                        content_type: params[3],
                        media_url: params[4],
                        external_message_id: params[5],
                        meta: state.insertMeta
                    }]
                };
            }
            if (/UPDATE conversations/i.test(text) && /last_outbound_at = NOW\(\)/i.test(text)) {
                state.updatedConversationSql = text;
                return { rows: [] };
            }
            throw new Error(`Unexpected bot milestone client query: ${text}`);
        },
        release: () => {}
    };

    return {
        state,
        query: async () => ({ rows: [] }),
        connect: async () => client
    };
}

describe('Communication Send Truth v1', () => {
    afterEach(clearModules);

    it('binds message search and assignment values in the business-scoped list and count', async () => {
        const queries = [];
        const hub = loadHub({ query: async (sql, params) => { queries.push({ sql, params }); return { rows: sql.includes('COUNT(*)') ? [{ total: 0 }] : [] }; } });
        await hub.getConversations({ businessContext: 'dar', status: 'open', channel: 'telegram', search: "customer's text", assignedTo: 'manager' });
        for (const query of queries) {
            assert.match(query.sql, /search_message.content ILIKE \$4/);
            assert.match(query.sql, /c.assigned_to = \$5/);
            assert.deepEqual(query.params.slice(0, 5), ['dar', 'open', 'telegram', "%customer's text%", 'manager']);
            assert.equal(query.sql.includes("customer's text"), false);
        }
    });

    it('counts and lists conversations that wait for a reply with one shared condition', async () => {
        const queries = [];
        const hub = loadHub({ query: async (sql, params) => {
            queries.push({ sql, params });
            if (sql.includes('answer.direction')) return { rows: [{ count: 3, total: 3 }] };
            return { rows: sql.includes('COUNT(*)') ? [{ total: 0 }] : [] };
        } });
        const waiting = sql => (sql.match(/\(c\.status IN \('open', 'pending'\)[\s\S]*?'botEvent'[\s\S]*?\)\)/) || [])[0];
        const stats = await hub.getStats({ businessContext: 'dar' });
        assert.equal(stats.needsReply, 3);
        const counter = queries.find(query => query.sql.includes('answer.direction'));
        assert.match(counter.sql, /business_context/);
        assert.equal(counter.params[0], 'dar');

        const condition = waiting(counter.sql);
        assert.match(condition, /answer\.created_at >= c\.last_inbound_at/);
        assert.match(condition, /NOT IN \('failed', 'later_failed'\)/, 'a failed send is not an answer');
        assert.match(condition, /'botEvent', ''\) <> 'true'/, 'an automatic notice is not an answer');
        assert.match(condition, /c\.channel <> 'binotel'/);

        queries.length = 0;
        await hub.getConversations({ businessContext: 'dar', needsReply: true });
        assert.ok(queries.length >= 2, 'list and total are both read');
        queries.forEach(query => assert.equal(waiting(query.sql), condition));
        queries.length = 0;
        await hub.getConversations({ businessContext: 'dar' });
        queries.forEach(query => assert.equal(query.sql.includes('answer.direction'), false));
    });

    it('reuses a durable send request after an HTTP retry and rejects changed content', async () => {
        const pool = createManualSendPool({ id: 901, channel: 'telegram', external_id: 'fixture', business_context: 'event_genix', meta: {} });
        const connect = pool.connect;
        let prior = null; let calls = 0; const locks = [];
        pool.connect = async () => {
            const client = await connect();
            return { release: client.release, query: async (sql, params) => {
                if (sql.includes('pg_advisory_xact_lock')) { locks.push(JSON.parse(params[0])); return { rows: [] }; }
                if (sql.includes("meta->>'clientRequestId'")) return { rows: prior ? [prior] : [] };
                return client.query(sql, params);
            } };
        };
        const hub = loadHub(pool, { sendTelegramMessage: async () => { calls++; return { ok: true, result: { message_id: 42 } }; } });
        const options = { businessContext: 'event_genix', clientRequestId: 'fixture-request-0001' };
        const first = await hub.sendManualMessage(901, 'Привіт', 'Manager', options);
        prior = { id: first.message.id, conversation_id: 901, content: 'Привіт', meta: { sendTruth: first.sendTruth } };
        const retry = await hub.sendManualMessage(901, 'Привіт', 'Manager', options);
        assert.equal(retry.duplicate, true); assert.equal(retry.message.id, first.message.id); assert.equal(calls, 1);
        assert.deepEqual(locks[0], ['omni-send', 'event_genix', 901, 'Manager', options.clientRequestId]);
        await assert.rejects(hub.sendManualMessage(901, 'Changed', 'Manager', options), error => error.statusCode === 409);
        assert.equal(calls, 1);
    });

    it('preserves provider acceptance when saving the result fails, and never resends', async () => {
        const pool = createManualSendPool({ id: 902, channel: 'telegram', external_id: 'fixture', meta: {} });
        const query = pool.query; let calls = 0;
        pool.query = async (sql, params) => {
            if (sql.includes('UPDATE conversation_messages') && params[3] === 'accepted') throw new Error('DB write failed after acceptance');
            return query(sql, params);
        };
        const hub = loadHub(pool, { sendTelegramMessage: async () => { calls++; return { ok: true, result: { message_id: 42 } }; } });
        const result = await hub.sendManualMessage(902, 'Привіт', 'Manager');
        assert.equal(calls, 1); assert.equal(result.sendTruth.providerAccepted, true);
        assert.equal(result.sendTruth.persistencePending, true); assert.equal(result.message.deliveryStatus, 'accepted');
        assert.equal(pool.state.deliveryUpdates.some(update => update.failed), false);
    });

    it('treats transport exceptions and uncertain provider responses as unknown', async () => {
        const pool = createManualSendPool({ id: 903, channel: 'telegram', external_id: 'fixture', meta: {} });
        const hub = loadHub(pool, { sendTelegramMessage: async () => { throw new Error('timeout'); } });
        const result = await hub.sendManualMessage(903, 'Привіт', 'Manager');
        assert.equal(result.sendTruth.status, 'provider_unknown'); assert.equal(result.sendTruth.providerAccepted, null);
        assert.equal(hub.normalizeProviderResult('sms', { success: false, uncertain: true, error: 'timeout' }).status, 'provider_unknown');
    });

    it('normalizes Telegram ok=false as immediate provider failure', () => {
        const hub = loadHub();
        const failed = hub.normalizeProviderResult('telegram', { ok: false, description: 'No bot token configured' });
        assert.equal(failed.status, 'provider_failed_immediate');
        assert.equal(failed.providerAttempted, true);
        assert.equal(failed.providerAccepted, false);
        assert.match(failed.error, /No bot token configured/);

        const accepted = hub.normalizeProviderResult('telegram', { ok: true, result: { message_id: 42 } });
        assert.equal(accepted.status, 'provider_attempted');
        assert.equal(accepted.providerAccepted, true);
        assert.equal(accepted.providerReference, 42);
        assert.equal(accepted.deliveryConfirmed, false);
    });

    it('Meta acceptance keeps a provider reference without claiming delivery', () => {
        const hub = loadHub();
        for (const channel of ['facebook', 'instagram']) {
            const accepted = hub.normalizeProviderResult(channel, { success: true, messageId: 'fixture-meta-mid' });
            assert.equal(accepted.status, 'provider_attempted');
            assert.equal(accepted.providerAccepted, true);
            assert.equal(accepted.providerReference, 'fixture-meta-mid');
            assert.equal(accepted.deliveryConfirmed, false);
            assert.doesNotMatch(accepted.message, /у v1/);
            assert.equal(hub.normalizeProviderResult(channel, { success: false, error: 'Permission denied' }).status, 'provider_failed_immediate');
            assert.equal(hub.normalizeProviderResult(channel, { success: false, uncertain: true, error: 'Timeout' }).status, 'provider_unknown');
        }
    });

    it('blocks inbound-only conversations before persisting outbound rows', async () => {
        const pool = createManualSendPool({
            id: 903,
            channel: 'binotel',
            external_id: '+380000000001',
            customer_name: 'Phone Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool);

        await assert.rejects(
            () => hub.sendManualMessage(903, 'Привіт', 'Manager'),
            err => err.code === 'CHANNEL_UNAVAILABLE' && err.sendTruth?.status === 'channel_unavailable'
        );
        assert.equal(pool.state.connectCalled, false);
    });

    it('surfaces Omni account connectivity truth and disconnected alerts', () => {
        const previous = {
            TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
            OMNI_TELEGRAM_BRIDGE_URL: process.env.OMNI_TELEGRAM_BRIDGE_URL,
            OMNI_TELEGRAM_BRIDGE_TOKEN: process.env.OMNI_TELEGRAM_BRIDGE_TOKEN,
            OMNI_TELEGRAM_WEBHOOK_SECRET: process.env.OMNI_TELEGRAM_WEBHOOK_SECRET,
            VIBER_TOKEN: process.env.VIBER_TOKEN,
            TURBOSMS_TOKEN: process.env.TURBOSMS_TOKEN,
            FLYSMS_API_KEY: process.env.FLYSMS_API_KEY,
            SMS_FLY_API_KEY: process.env.SMS_FLY_API_KEY,
            SMSFLY_API_KEY: process.env.SMSFLY_API_KEY,
            FB_PAGE_TOKEN: process.env.FB_PAGE_TOKEN,
            IG_PAGE_TOKEN: process.env.IG_PAGE_TOKEN,
            BINOTEL_WEBHOOK_SECRET: process.env.BINOTEL_WEBHOOK_SECRET,
        };
        delete process.env.TELEGRAM_BOT_TOKEN;
        delete process.env.OMNI_TELEGRAM_BRIDGE_URL;
        delete process.env.OMNI_TELEGRAM_BRIDGE_TOKEN;
        delete process.env.OMNI_TELEGRAM_WEBHOOK_SECRET;
        delete process.env.VIBER_TOKEN;
        delete process.env.FLYSMS_API_KEY;
        delete process.env.SMS_FLY_API_KEY;
        delete process.env.SMSFLY_API_KEY;
        process.env.TURBOSMS_TOKEN = 'sms-token';
        delete process.env.FB_PAGE_TOKEN;
        delete process.env.IG_PAGE_TOKEN;
        process.env.BINOTEL_WEBHOOK_SECRET = 'binotel-secret';
        clearModules();
        const accounts = require('../services/omni-accounts');

        try {
            const statuses = accounts.getOmniAccountStatuses({ now: new Date('2099-05-15T10:00:00Z') });
            const sms = statuses.find(acc => acc.channel === 'sms');
            const telegram = statuses.find(acc => acc.channel === 'telegram');
            const binotel = statuses.find(acc => acc.channel === 'binotel');
            assert.equal(sms.status, 'limited');
            assert.equal(sms.sendCapable, true);
            assert.equal(telegram.status, 'disconnected');
            assert.equal(telegram.sendCapable, false);
            assert.equal(binotel.status, 'history_only');
            assert.equal(binotel.sendCapable, false);

            const alerts = accounts.getOmniAccountAlerts({ now: new Date('2099-05-15T10:00:00Z') });
            assert.ok(alerts.some(alert => alert.id === 'omni_telegram_disconnected'));
            assert.ok(alerts.some(alert => alert.id === 'omni_binotel_history_only'));
            assert.ok(alerts.every(alert => alert.source === 'omni_accounts'));
        } finally {
            Object.entries(previous).forEach(([key, value]) => {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
            clearModules();
        }
    });

    it('exposes SMS as a provider-selectable channel with FlySMS default and TurboSMS compatibility', () => {
        const previous = {
            TURBOSMS_TOKEN: process.env.TURBOSMS_TOKEN,
            TURBOSMS_SENDER: process.env.TURBOSMS_SENDER,
            FLYSMS_API_KEY: process.env.FLYSMS_API_KEY,
            SMS_FLY_API_KEY: process.env.SMS_FLY_API_KEY,
            SMSFLY_API_KEY: process.env.SMSFLY_API_KEY,
            FLYSMS_SENDER: process.env.FLYSMS_SENDER,
            SMS_FLY_SENDER: process.env.SMS_FLY_SENDER,
            SMSFLY_SENDER: process.env.SMSFLY_SENDER,
        };
        Object.keys(previous).forEach(key => delete process.env[key]);

        try {
            clearModules();
            let accounts = require('../services/omni-accounts');
            let sms = accounts.getOmniAccountStatuses({ now: new Date('2099-05-15T10:00:00Z') })
                .find(acc => acc.channel === 'sms');
            assert.equal(sms.provider, 'flysms');
            assert.equal(sms.providerLabel, 'FlySMS');
            assert.deepEqual(sms.providerOptions.map(option => option.value), ['turbosms', 'flysms']);
            assert.ok(sms.setupFields.some(field => field.name === 'apiKey' && /FlySMS/.test(field.label)));
            assert.ok(!sms.setupFields.some(field => field.label === 'Токен TurboSMS'));

            clearModules();
            process.env.TURBOSMS_TOKEN = 'legacy-turbosms-token';
            accounts = require('../services/omni-accounts');
            sms = accounts.getOmniAccountStatuses({ now: new Date('2099-05-15T10:00:00Z') })
                .find(acc => acc.channel === 'sms');
            assert.equal(sms.provider, 'turbosms');
            assert.equal(sms.providerLabel, 'TurboSMS');
            assert.ok(sms.setupFields.some(field => field.name === 'token' && field.label === 'Токен TurboSMS'));
        } finally {
            Object.entries(previous).forEach(([key, value]) => {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
            clearModules();
        }
    });

    it('separates Telegram inbox readiness from the report bot binding', () => {
        const previous = {
            TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
            TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
            OMNI_TELEGRAM_BRIDGE_URL: process.env.OMNI_TELEGRAM_BRIDGE_URL,
            OMNI_TELEGRAM_BRIDGE_TOKEN: process.env.OMNI_TELEGRAM_BRIDGE_TOKEN,
            OMNI_TELEGRAM_WEBHOOK_SECRET: process.env.OMNI_TELEGRAM_WEBHOOK_SECRET,
            REPORT_BOT_TOKEN: process.env.REPORT_BOT_TOKEN,
            REPORT_BOT_USERNAME: process.env.REPORT_BOT_USERNAME,
        };
        delete process.env.TELEGRAM_BOT_TOKEN;
        delete process.env.TELEGRAM_BOT_USERNAME;
        delete process.env.OMNI_TELEGRAM_BRIDGE_URL;
        delete process.env.OMNI_TELEGRAM_BRIDGE_TOKEN;
        delete process.env.OMNI_TELEGRAM_WEBHOOK_SECRET;
        process.env.REPORT_BOT_TOKEN = '123456:abcdefghijklmnopqrstuvwxyz';
        process.env.REPORT_BOT_USERNAME = '@eventgenix_report_bot';
        clearModules();
        const accounts = require('../services/omni-accounts');

        try {
            const statuses = accounts.getOmniAccountStatuses({ now: new Date('2099-05-15T10:00:00Z') });
            const telegram = statuses.find(acc => acc.channel === 'telegram');
            const reportBot = statuses.find(acc => acc.channel === 'report_bot');
            assert.equal(telegram.provider, 'telegram');
            assert.equal(telegram.purpose, 'inbox');
            assert.equal(telegram.connected, false);
            assert.equal(telegram.sendCapable, false);
            assert.equal(reportBot.provider, 'telegram');
            assert.equal(reportBot.purpose, 'reports');
            assert.equal(reportBot.connected, true);
            assert.equal(reportBot.sendCapable, true);
        } finally {
            Object.entries(previous).forEach(([key, value]) => {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
            clearModules();
        }
    });

    it('treats the Майстерня bot bridge env as a send-capable Telegram inbox', () => {
        const previous = {
            TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
            TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
            OMNI_TELEGRAM_BRIDGE_URL: process.env.OMNI_TELEGRAM_BRIDGE_URL,
            OMNI_TELEGRAM_BRIDGE_TOKEN: process.env.OMNI_TELEGRAM_BRIDGE_TOKEN,
            OMNI_TELEGRAM_WEBHOOK_SECRET: process.env.OMNI_TELEGRAM_WEBHOOK_SECRET,
            OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT: process.env.OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT,
        };
        delete process.env.TELEGRAM_BOT_TOKEN;
        delete process.env.TELEGRAM_BOT_USERNAME;
        process.env.OMNI_TELEGRAM_BRIDGE_URL = 'https://maister-bot.example.test/integrations/eventgenix/telegram/send';
        process.env.OMNI_TELEGRAM_BRIDGE_TOKEN = 'bridge-send-token';
        process.env.OMNI_TELEGRAM_WEBHOOK_SECRET = 'bridge-webhook-secret';
        process.env.OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT = 'maysternya_doli';
        clearModules();
        const accounts = require('../services/omni-accounts');

        try {
            const telegram = accounts.getOmniAccountStatuses({
                now: new Date('2099-05-15T10:00:00Z'),
                businessContext: 'maysternya_doli'
            })
                .find(acc => acc.channel === 'telegram');
            assert.equal(telegram.connected, true);
            assert.equal(telegram.sendCapable, true);
            assert.equal(telegram.receiveCapable, false);
            assert.equal(telegram.lastCheckedAt, null);
            assert.equal(telegram.source, 'environment');
            assert.match(telegram.accountName, /Telegram bot bridge/);
        } finally {
            Object.entries(previous).forEach(([key, value]) => {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
            clearModules();
        }
    });

    it('does not leak scoped Telegram bridge env into the default business context', () => {
        const previous = {
            TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
            TELEGRAM_BOT_USERNAME: process.env.TELEGRAM_BOT_USERNAME,
            TELEGRAM_DEFAULT_CHAT_ID: process.env.TELEGRAM_DEFAULT_CHAT_ID,
            OMNI_TELEGRAM_BRIDGE_URL: process.env.OMNI_TELEGRAM_BRIDGE_URL,
            OMNI_TELEGRAM_BRIDGE_TOKEN: process.env.OMNI_TELEGRAM_BRIDGE_TOKEN,
            OMNI_TELEGRAM_WEBHOOK_SECRET: process.env.OMNI_TELEGRAM_WEBHOOK_SECRET,
            OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT: process.env.OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT,
        };
        delete process.env.TELEGRAM_BOT_TOKEN;
        delete process.env.TELEGRAM_BOT_USERNAME;
        delete process.env.TELEGRAM_DEFAULT_CHAT_ID;
        process.env.OMNI_TELEGRAM_BRIDGE_URL = 'https://maister-bot.example.test/integrations/eventgenix/telegram/send';
        process.env.OMNI_TELEGRAM_BRIDGE_TOKEN = 'bridge-send-token';
        process.env.OMNI_TELEGRAM_WEBHOOK_SECRET = 'bridge-webhook-secret';
        process.env.OMNI_TELEGRAM_BRIDGE_BUSINESS_CONTEXT = 'maysternya_doli';
        clearModules();
        const accounts = require('../services/omni-accounts');

        try {
            const defaultTelegram = accounts.getOmniAccountStatuses({
                now: new Date('2099-05-15T10:00:00Z')
            })
                .find(acc => acc.channel === 'telegram');
            const scopedTelegram = accounts.getOmniAccountStatuses({
                now: new Date('2099-05-15T10:00:00Z'),
                businessContext: 'maysternya_doli'
            })
                .find(acc => acc.channel === 'telegram');

            assert.equal(defaultTelegram.connected, false);
            assert.equal(defaultTelegram.sendCapable, false);
            assert.equal(defaultTelegram.accountName, null);
            assert.equal(defaultTelegram.maskedIdentifier, null);
            assert.equal(scopedTelegram.connected, true);
            assert.equal(scopedTelegram.sendCapable, true);
        } finally {
            Object.entries(previous).forEach(([key, value]) => {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
            clearModules();
        }
    });

    it('builds Telegram bridge send requests with auth and business context headers', async () => {
        clearModules();
        installMock('../services/omni-accounts', {
            resolveOmniRuntimeConfig: async (channel, options = {}) => {
                assert.equal(channel, 'telegram');
                assert.equal(options.businessContext, 'maysternya_doli');
                return {
                    bridgeSendUrl: 'https://maister-bot.example.test/integrations/eventgenix/telegram/send',
                    bridgeSendToken: 'bridge-send-token',
                };
            }
        });
        const originalFetch = global.fetch;
        const calls = [];
        global.fetch = async (url, options = {}) => {
            calls.push({ url, options });
            return {
                ok: true,
                text: async () => JSON.stringify({ ok: true, result: { message_id: 88 } }),
            };
        };

        try {
            const { sendTelegramBridgeMessage } = require('../services/omni-telegram-bridge');
            const result = await sendTelegramBridgeMessage('12345', 'Привіт з CRM', {
                businessContext: 'maysternya_doli',
            });

            assert.equal(result.ok, true);
            assert.equal(result.result.message_id, 88);
            assert.equal(calls.length, 1);
            assert.equal(calls[0].url, 'https://maister-bot.example.test/integrations/eventgenix/telegram/send');
            assert.equal(calls[0].options.method, 'POST');
            assert.equal(calls[0].options.headers.Authorization, 'Bearer bridge-send-token');
            assert.equal(calls[0].options.headers['X-Business-Context'], 'maysternya_doli');
            assert.deepEqual(JSON.parse(calls[0].options.body), {
                chat_id: '12345',
                text: 'Привіт з CRM',
                disable_notification: false,
                business_context: 'maysternya_doli',
            });
        } finally {
            global.fetch = originalFetch;
            clearModules();
        }
    });

    it('keeps a token-backed Telegram inbox with a webhook secret owned by inbox', async () => {
        clearModules();
        installMock('../db', { pool: { query: async () => ({ rows: [{
            channel: 'telegram', purpose: 'inbox', status: 'connected',
            credentials: { values: { botUsername: '@fixture_inbox_bot' },
                secrets: { botToken: 'encrypted-fixture', webhookSecret: 'encrypted-fixture' } },
        }] }) } });
        const accounts = require('../services/omni-accounts');
        assert.equal(await accounts.hasActiveTelegramInboxConnection(), true);
        clearModules();
    });

    it('treats needs_rebind Telegram inbox rows as disconnected and non-send-capable', async () => {
        clearModules();
        installMock('../db', {
            pool: {
                query: async (sql, params = []) => {
                    const text = String(sql).replace(/\s+/g, ' ').trim();
                    if (/FROM omni_provider_connections WHERE channel = \$1/i.test(text)) {
                        assert.equal(params[0], 'telegram');
                        return {
                            rows: [{
                                channel: 'telegram',
                                provider: 'telegram',
                                purpose: 'inbox',
                                provider_kind: 'bot',
                                status: 'needs_rebind',
                                credentials: {
                                    values: { botUsername: '@old_report_bot' },
                                    secrets: { apiKey: 'masked' },
                                    masks: {},
                                },
                                account_display_name: 'Old report bot',
                                masked_identifier: '@old_report_bot',
                                send_enabled: false,
                                receive_enabled: false,
                                warning: 'Legacy Telegram row looked like a report/alerts bot.',
                                last_checked_at: '2099-05-15T09:00:00Z',
                                last_changed_at: '2099-05-15T09:00:00Z',
                                changed_by: 'legacy repair',
                                last_test_at: null,
                                last_test_status: null,
                                last_test_message: null,
                            }],
                        };
                    }
                    if (/FROM omni_channel_health WHERE business_context = \$1/i.test(text)) return { rows: [] };
                    throw new Error(`Unexpected query: ${text}`);
                },
            },
        });
        const accounts = require('../services/omni-accounts');
        const telegram = await accounts.getOmniAccountStatusAsync('telegram', { now: new Date('2099-05-15T10:00:00Z') });

        assert.equal(telegram.status, 'needs_rebind');
        assert.equal(telegram.connected, false);
        assert.equal(telegram.sendCapable, false);
        assert.equal(telegram.receiveCapable, false);
        assert.ok(telegram.supportedActions.includes('connect'));
        assert.ok(telegram.supportedActions.includes('disconnect'));
        clearModules();
    });

    it('blocks environment connector sends when the latest health check explicitly denies send capability', async () => {
        const keys = [
            'OMNI_VIBER_PERSONAL_BRIDGE_ID',
            'OMNI_VIBER_PERSONAL_ACCOUNT_ID',
            'OMNI_VIBER_PERSONAL_ACCOUNT_EPOCH',
            'OMNI_VIBER_PERSONAL_BRIDGE_TOKEN',
        ];
        const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
        Object.assign(process.env, {
            OMNI_VIBER_PERSONAL_BRIDGE_ID: 'bridge-fixture',
            OMNI_VIBER_PERSONAL_ACCOUNT_ID: 'account-fixture',
            OMNI_VIBER_PERSONAL_ACCOUNT_EPOCH: '1',
            OMNI_VIBER_PERSONAL_BRIDGE_TOKEN: 'fixture-token-at-least-24-characters',
        });
        clearModules();
        installMock('../db', { pool: { query: async sql => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (/FROM omni_provider_connections WHERE channel = \$1/i.test(text)) return { rows: [] };
            if (/FROM omni_channel_health WHERE business_context = \$1/i.test(text)) return { rows: [{
                channel: 'viber_personal',
                checked_at: '2099-05-15T10:00:00Z',
                check_result: { status: 'partial', sendCapable: false, receiveCapable: false },
            }] };
            throw new Error(`Unexpected query: ${text}`);
        } } });

        try {
            const accounts = require('../services/omni-accounts');
            const account = await accounts.getOmniAccountStatusAsync('viber_personal', {
                now: new Date('2099-05-15T10:01:00Z'),
            });
            assert.equal(account.connected, true);
            assert.equal(account.sendCapable, false);
            assert.equal(account.receiveCapable, false);
            assert.equal(await accounts.isOmniChannelSendCapableAsync('viber_personal', {
                now: new Date('2099-05-15T10:01:00Z'),
            }), false);
        } finally {
            Object.entries(previous).forEach(([key, value]) => {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
            clearModules();
        }
    });

    it('maintains durable last inbound timestamp when inbound messages are saved', async () => {
        const pool = createInboundPool();
        const hub = loadHub(pool);

        const message = await hub.saveInboundMessage(901, {
            senderName: 'Guest',
            content: 'Hello',
            contentType: 'text',
            externalMessageId: 'in-1',
            meta: { source: 'test' },
            rawEvent: {
                update_id: 101,
                message: {
                    message_id: 1,
                    text: 'Hello',
                    chat: { id: 901, type: 'private' }
                }
            }
        });

        assert.equal(message.direction, 'inbound');
        assert.equal(message.deliveryStatus, null);
        assert.deepEqual(pool.state.duplicateCheck, {
            conversationId: 901,
            externalMessageId: 'in-1'
        });
        assert.equal(pool.state.insertMeta.source, 'test');
        assert.equal(pool.state.insertMeta.rawEvent.update_id, 101);
        assert.equal(pool.state.inboundUpdateSeen, true);
        assert.equal(pool.state.replyClearSeen, true);
    });

    it('deduplicates inbound messages by conversation and external message id', async () => {
        const pool = createDuplicateInboundPool();
        const hub = loadHub(pool);

        const message = await hub.saveInboundMessage(901, {
            senderName: 'Guest',
            content: 'Duplicate payload',
            contentType: 'text',
            externalMessageId: 'in-1',
            meta: { source: 'test' },
            rawEvent: { update_id: 102 }
        });

        assert.equal(message.id, 779);
        assert.equal(message.content, 'Already saved');
        assert.deepEqual(pool.state.duplicateCheck, {
            conversationId: 901,
            externalMessageId: 'in-1'
        });
        assert.equal(pool.state.inserted, false);
        assert.equal(pool.state.updatedConversation, false);
    });

    it('saves bot milestones as outbound transcript events without clearing unread state', async () => {
        const pool = createBotMilestonePool();
        const hub = loadHub(pool);

        const message = await hub.saveBotMilestoneMessage(902, {
            senderName: 'Maysternya Bot',
            content: 'User started MASKA.',
            contentType: 'text',
            externalMessageId: 'bot:mask_game_started:1530151619:test',
            meta: {
                eventKey: 'mask_game_started',
                occurredAt: '2026-06-22T10:00:00.000Z'
            },
            rawEvent: {
                event_type: 'bot_milestone',
                telegram_user_id: '1530151619'
            }
        });

        assert.equal(message.direction, 'outbound');
        assert.equal(message.deliveryStatus, null);
        assert.deepEqual(pool.state.duplicateCheck, {
            conversationId: 902,
            externalMessageId: 'bot:mask_game_started:1530151619:test'
        });
        assert.equal(pool.state.insertMeta.botEvent, true);
        assert.equal(pool.state.insertMeta.direction, 'bot_outbound');
        assert.equal(pool.state.insertMeta.eventKey, 'mask_game_started');
        assert.equal(pool.state.insertMeta.rawEvent.event_type, 'bot_milestone');
        assert.match(pool.state.updatedConversationSql, /last_outbound_at = NOW\(\)/);
        assert.doesNotMatch(pool.state.updatedConversationSql, /unread_count\s*=\s*0/i);
    });

    it('persists send truth in message meta and durable fields after immediate provider failure', async () => {
        const pool = createManualSendPool({
            id: 904,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramMessage: async () => ({ ok: false, description: 'No bot token configured' })
        });

        const result = await hub.sendManualMessage(904, 'Привіт', 'Manager');
        assert.equal(result.sendTruth.status, 'provider_failed_immediate');
        assert.equal(result.message.meta.sendTruth.status, 'provider_failed_immediate');
        assert.equal(result.message.deliveryStatus, 'failed');
        assert.match(result.message.deliveryError, /No bot token configured/);
        assert.equal(pool.state.savedTruth.providerAccepted, false);
        assert.deepEqual(
            pool.state.deliveryUpdates.map(update => update.deliveryStatus),
            ['saved', 'attempted', 'failed']
        );
        assert.equal(pool.state.deliveryUpdates.at(-1).failed, true);
        assert.equal(pool.state.conversationUpdates.length, 1);
    });

    it('persists provider references and accepted immediate status without claiming final delivery', async () => {
        const pool = createManualSendPool({
            id: 905,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramMessage: async () => ({ ok: true, result: { message_id: 42 } })
        });

        const result = await hub.sendManualMessage(905, 'Привіт', 'Manager');
        assert.equal(result.sendTruth.status, 'provider_attempted');
        assert.equal(result.sendTruth.deliveryConfirmed, false);
        assert.equal(result.message.deliveryStatus, 'accepted');
        assert.equal(result.message.providerMessageId, '42');
        assert.equal(result.message.providerAcceptedAt, '2099-05-13T10:00:02Z');
        assert.deepEqual(
            pool.state.deliveryUpdates.map(update => update.deliveryStatus),
            ['saved', 'attempted', 'accepted']
        );
    });


    it('persists WhatsApp provider references through the shared send truth flow', async () => {
        const previousPublicAppUrl = process.env.PUBLIC_APP_URL;
        process.env.PUBLIC_APP_URL = 'https://crm.example.test';
        const pool = createManualSendPool({
            id: 906,
            channel: 'whatsapp',
            external_id: '380671112233',
            customer_name: 'WhatsApp Lead',
            status: 'open',
            last_inbound_at: '2099-05-13T09:30:00Z',
            meta: {}
        });
        const calls = [];
        const hub = loadHub(pool, {
            sendWhatsApp: async (...args) => {
                calls.push(args);
                return { success: true, messages: [{ id: 'wamid.outbound-906' }], result: { messages: [{ id: 'wamid.outbound-906' }] } };
            },
            whatsappReplyWindowState: () => ({ open: true }),
        });

        try {
            const result = await hub.sendManualMessage(906, 'Привіт у WhatsApp', 'Manager');
            assert.equal(calls.length, 1);
            assert.equal(calls[0][0], '380671112233');
            assert.equal(calls[0][1], 'Привіт у WhatsApp');
            assert.equal(result.sendTruth.status, 'provider_attempted');
            assert.equal(result.message.deliveryStatus, 'accepted');
            assert.equal(result.message.providerMessageId, 'wamid.outbound-906');
            assert.equal(pool.state.savedTruth.providerReference, 'wamid.outbound-906');
            assert.deepEqual(
                pool.state.deliveryUpdates.map(update => update.deliveryStatus),
                ['saved', 'attempted', 'accepted']
            );
        } finally {
            if (previousPublicAppUrl === undefined) delete process.env.PUBLIC_APP_URL;
            else process.env.PUBLIC_APP_URL = previousPublicAppUrl;
        }
    });

    it('blocks free-form WhatsApp replies when the customer care window is closed', async () => {
        const previousPublicAppUrl = process.env.PUBLIC_APP_URL;
        process.env.PUBLIC_APP_URL = 'https://crm.example.test';
        const pool = createManualSendPool({
            id: 907,
            channel: 'whatsapp',
            external_id: '380671112233',
            customer_name: 'WhatsApp Lead',
            status: 'open',
            last_inbound_at: '2099-05-11T09:30:00Z',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendWhatsApp: async () => { throw new Error('WhatsApp send must not be attempted outside the reply window'); },
            whatsappReplyWindowState: () => ({ open: false, message: 'WhatsApp customer care window is closed.' }),
        });

        try {
            await assert.rejects(
                () => hub.sendManualMessage(907, 'Запізніла відповідь', 'Manager'),
                error => {
                    assert.equal(error.code, 'WHATSAPP_REPLY_WINDOW_CLOSED');
                    assert.equal(error.statusCode, 400);
                    assert.equal(error.sendTruth.status, 'channel_unavailable');
                    return true;
                }
            );
            assert.equal(pool.state.connectCalled, false);
            assert.equal(pool.state.deliveryUpdates.length, 0);
        } finally {
            if (previousPublicAppUrl === undefined) delete process.env.PUBLIC_APP_URL;
            else process.env.PUBLIC_APP_URL = previousPublicAppUrl;
        }
    });

    it('lists approved WhatsApp templates only for the scoped WhatsApp conversation', async () => {
        const pool = createManualSendPool({
            id: 917,
            business_context: 'dar',
            channel: 'whatsapp',
            external_id: '380671112233',
            customer_name: 'QA WhatsApp',
            status: 'open',
            last_inbound_at: '2099-05-11T09:30:00Z',
            meta: {}
        });
        const calls = [];
        const hub = loadHub(pool, {
            omniAccountStatus: { channel: 'whatsapp', connected: true, sendCapable: true, status: 'connected' },
            fetchApprovedWhatsAppTemplates: async options => {
                calls.push(options);
                return [{ name: 'follow_up', language: 'uk', status: 'APPROVED', supported: true }];
            },
            whatsappReplyWindowState: () => ({ open: false, closesAt: '2099-05-12T09:30:00Z', remainingMs: 0 }),
        });

        const result = await hub.getWhatsAppTemplatesForConversation(917, { businessContext: 'dar', refresh: true });
        assert.equal(result.templates.length, 1);
        assert.equal(result.replyWindow.open, false);
        assert.deepEqual(calls, [{ businessContext: 'dar', refresh: true }]);
    });

    it('sends an approved template outside the reply window through the shared idempotent lifecycle', async () => {
        const pool = createManualSendPool({
            id: 918,
            business_context: 'dar',
            channel: 'whatsapp',
            external_id: '380671112233',
            customer_name: 'QA WhatsApp',
            status: 'open',
            last_inbound_at: '2099-05-11T09:30:00Z',
            meta: {}
        });
        const sends = [];
        const hub = loadHub(pool, {
            omniAccountStatus: { channel: 'whatsapp', connected: true, sendCapable: true, status: 'connected' },
            whatsappReplyWindowState: () => ({ open: false }),
            prepareWhatsAppTemplateRequest: async (request, options) => {
                assert.equal(options.businessContext, 'dar');
                assert.equal(request.name, 'follow_up');
                return { name: 'follow_up', language: 'uk', category: 'UTILITY', preview: 'Вітаємо, Сергію', components: [{ type: 'body', parameters: [{ type: 'text', text: 'Сергію' }] }] };
            },
            sendWhatsAppTemplate: async (...args) => {
                sends.push(args);
                return { success: true, messages: [{ id: 'wamid.template-918' }] };
            },
        });
        const options = {
            businessContext: 'dar',
            clientRequestId: 'aaaaaaaaaaaaaaaaaaaa',
            whatsappTemplate: { name: 'follow_up', language: 'uk', parameters: { body: { 1: 'Сергію' } } },
        };

        const first = await hub.sendManualMessage(918, '', 'Manager', options);
        const duplicate = await hub.sendManualMessage(918, '', 'Manager', options);

        assert.equal(sends.length, 1);
        assert.equal(sends[0][0], '380671112233');
        assert.equal(sends[0][1].name, 'follow_up');
        assert.equal(first.message.providerMessageId, 'wamid.template-918');
        assert.deepEqual(pool.state.insertedMeta.whatsappTemplate, { name: 'follow_up', language: 'uk', category: 'UTILITY' });
        assert.equal(duplicate.duplicate, true);
    });

    it('persists a Meta template rejection beside the concrete outbound message', async () => {
        const pool = createManualSendPool({
            id: 920, business_context: 'dar', channel: 'whatsapp', external_id: '380671112233',
            customer_name: 'QA WhatsApp', status: 'open', last_inbound_at: '2099-05-11T09:30:00Z', meta: {}
        });
        const hub = loadHub(pool, {
            omniAccountStatus: { channel: 'whatsapp', connected: true, sendCapable: true, status: 'connected' },
            whatsappReplyWindowState: () => ({ open: false }),
            prepareWhatsAppTemplateRequest: async () => ({ name: 'follow_up', language: 'uk', category: 'UTILITY', preview: 'Вітаємо', components: [] }),
            sendWhatsAppTemplate: async () => ({ success: false, code: 'provider_error', error: 'Template is paused' }),
        });

        const result = await hub.sendWhatsAppTemplateMessage(920, { name: 'follow_up', language: 'uk' }, 'Manager', {
            businessContext: 'dar', clientRequestId: 'cccccccccccccccccccc'
        });

        assert.equal(result.sendTruth.status, 'provider_failed_immediate');
        assert.equal(result.message.deliveryStatus, 'failed');
        assert.match(result.message.meta.sendTruth.error, /Template is paused/);
        assert.deepEqual(pool.state.insertedMeta.whatsappTemplate, { name: 'follow_up', language: 'uk', category: 'UTILITY' });
    });

    it('rejects a WhatsApp template for a different channel', async () => {
        const pool = createManualSendPool({ id: 919, business_context: 'dar', channel: 'telegram', external_id: '42', status: 'open', meta: {} });
        const hub = loadHub(pool);
        await assert.rejects(
            () => hub.sendWhatsAppTemplateMessage(919, { name: 'follow_up', language: 'uk' }, 'Manager', { businessContext: 'dar', clientRequestId: 'bbbbbbbbbbbbbbbbbbbb' }),
            error => error.code === 'WHATSAPP_TEMPLATE_WRONG_CHANNEL' && error.statusCode === 400
        );
        assert.equal(pool.state.connectCalled, false);
    });

    it('sends Telegram inbox replies without the global forum thread id', async () => {
        const pool = createManualSendPool({
            id: 916,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const calls = [];
        const hub = loadHub(pool, {
            sendTelegramMessage: async (...args) => {
                calls.push(args);
                return { ok: true, result: { message_id: 42 } };
            }
        });

        await hub.sendManualMessage(916, 'Привіт', 'Manager');

        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], '12345');
        assert.equal(calls[0][1], 'Привіт');
        assert.deepEqual(calls[0][2], { company: 'event_genix', purpose: 'customer', skipThread: true, plainText: true, retries: 1 });
    });

    it('sends Telegram inbox replies through the Майстерня bot bridge when configured', async () => {
        const pool = createManualSendPool({
            id: 918,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            business_context: 'maysternya_doli',
            meta: {}
        });
        const calls = [];
        const hub = loadHub(pool, {
            sendTelegramBridgeMessage: async (...args) => {
                calls.push(args);
                return { ok: true, result: { message_id: 77 } };
            },
            sendTelegramMessage: async () => {
                throw new Error('direct Telegram sender should not be called');
            }
        });

        const result = await hub.sendManualMessage(918, 'Привіт з CRM', 'Manager', {
            businessContext: 'maysternya_doli'
        });

        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], '12345');
        assert.equal(calls[0][1], 'Привіт з CRM');
        assert.deepEqual(calls[0][2], { businessContext: 'maysternya_doli' });
        assert.equal(result.sendTruth.status, 'provider_attempted');
        assert.equal(result.message.providerMessageId, '77');
    });

    it('marks Telegram bridge auth failures as failed outbound delivery', async () => {
        const pool = createManualSendPool({
            id: 919,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            business_context: 'maysternya_doli',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramBridgeMessage: async () => ({
                ok: false,
                description: 'Invalid EventGenix Omni send token',
                error_code: 401,
            }),
            sendTelegramMessage: async () => {
                throw new Error('direct Telegram sender should not be called');
            }
        });

        const result = await hub.sendManualMessage(919, 'Привіт з CRM', 'Manager', {
            businessContext: 'maysternya_doli'
        });

        assert.equal(result.sendTruth.status, 'provider_failed_immediate');
        assert.equal(result.sendTruth.providerAccepted, false);
        assert.equal(result.message.deliveryStatus, 'failed');
        assert.match(result.message.deliveryError, /Invalid EventGenix Omni send token/);
        assert.deepEqual(
            pool.state.deliveryUpdates.map(update => update.deliveryStatus),
            ['saved', 'attempted', 'failed']
        );
        assert.equal(pool.state.deliveryUpdates.at(-1).providerAccepted, false);
    });

    it('does not set reply expectation on ordinary outbound sends', async () => {
        const pool = createManualSendPool({
            id: 915,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramMessage: async () => ({ ok: true, result: { message_id: 42 } })
        });

        await hub.sendManualMessage(915, 'Привіт', 'Manager');

        assert.equal(pool.state.replyExpectationUpdates.length, 0);
    });

    it('sets explicit reply expectation only when requested and delivery did not fail immediately', async () => {
        const pool = createManualSendPool({
            id: 916,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramMessage: async () => ({ ok: true, result: { message_id: 42 } })
        });

        const result = await hub.sendManualMessage(916, 'Привіт', 'Manager', {
            replyExpected: true,
            replyOwner: 'Manager User',
            replyOwnerUserId: 501,
            replySlaAt: '2099-05-14T10:00:00.000Z'
        });

        assert.equal(pool.state.replyExpectationUpdates.length, 1);
        assert.deepEqual(pool.state.replyExpectationUpdates[0], {
            conversationId: 916,
            messageId: 777,
            owner: 'Manager User',
            ownerUserId: 501,
            slaAt: '2099-05-14T10:00:00.000Z'
        });
        assert.equal(result.conversation.replyExpected, true);
        assert.equal(result.conversation.waitingReply, true);
        assert.equal(result.conversation.replyOwner, 'Manager User');
        assert.equal(result.conversation.replyOwnerUserId, 501);
        assert.equal(result.conversation.replySlaState, 'on_track');
        assert.equal(result.replyExpectation.expected, true);
        assert.equal(result.replyExpectation.owner, 'Manager User');
        assert.equal(result.replyExpectation.ownerUserId, 501);
        assert.equal(result.replyExpectation.slaState, 'on_track');
    });

    it('does not leave waiting_reply active when immediate delivery fails', async () => {
        const pool = createManualSendPool({
            id: 917,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramMessage: async () => ({ ok: false, description: 'No bot token configured' })
        });

        const result = await hub.sendManualMessage(917, 'Привіт', 'Manager', {
            replyExpected: true,
            replyOwner: 'Manager User'
        });

        assert.equal(result.message.deliveryStatus, 'failed');
        assert.equal(pool.state.replyExpectationUpdates.length, 0);
    });

    it('persists unknown immediate provider result conservatively', async () => {
        const pool = createManualSendPool({
            id: 906,
            channel: 'telegram',
            external_id: '12345',
            customer_name: 'Telegram Lead',
            status: 'open',
            meta: {}
        });
        const hub = loadHub(pool, {
            sendTelegramMessage: async () => ({})
        });

        const result = await hub.sendManualMessage(906, 'Привіт', 'Manager');
        assert.equal(result.sendTruth.status, 'provider_unknown');
        assert.equal(result.message.deliveryStatus, 'unknown');
        assert.equal(result.message.providerAcceptedAt, null);
        assert.equal(result.message.failedAt, null);
        assert.deepEqual(
            pool.state.deliveryUpdates.map(update => update.deliveryStatus),
            ['saved', 'attempted', 'unknown']
        );
    });

    it('maps durable delivery fields safely when legacy meta is absent', () => {
        const hub = loadHub();
        const mapped = hub.mapMessageRow({
            id: 907,
            conversation_id: 901,
            direction: 'outbound',
            sender_name: 'Manager',
            content: 'Hello',
            content_type: 'text',
            media_url: null,
            external_message_id: null,
            ai_generated: false,
            read_at: null,
            meta: {},
            provider_message_id: 'provider-42',
            delivery_status: 'accepted',
            delivery_error: null,
            send_attempted_at: '2099-05-13T10:00:01Z',
            provider_accepted_at: '2099-05-13T10:00:02Z',
            failed_at: null,
            created_at: '2099-05-13T10:00:00Z'
        });

        assert.equal(mapped.deliveryStatus, 'accepted');
        assert.equal(mapped.providerMessageId, 'provider-42');
        assert.equal(mapped.sendTruth.status, 'provider_attempted');
        assert.equal(mapped.meta.sendTruth.providerReference, 'provider-42');
    });

    it('defines the additive durable communication truth migration', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const migration = fs.readFileSync(
            path.join(repoRoot, 'db/migrations/168_durable_communication_truth_schema.sql'),
            'utf8'
        );

        assert.match(migration, /MIGRATION_KIND: schema/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS provider_message_id/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS delivery_status/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS send_attempted_at/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS last_inbound_at/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS last_outbound_at/);
        assert.match(migration, /delivery_status IN \('saved', 'attempted', 'accepted', 'failed', 'unknown'\)/);
        assert.doesNotMatch(migration, /awaiting_reply_since/);
        assert.doesNotMatch(migration, /reply_expected/);
    });

    it('defines the additive canonical reply expectation migration without backfill', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const migration = fs.readFileSync(
            path.join(repoRoot, 'db/migrations/170_canonical_reply_expectation_v1.sql'),
            'utf8'
        );

        assert.match(migration, /MIGRATION_KIND: schema/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS reply_expected BOOLEAN NOT NULL DEFAULT false/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS awaiting_reply_since/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS reply_expected_message_id/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS reply_owner/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS reply_sla_at/);
        assert.match(migration, /idx_conversations_reply_waiting/);
        assert.doesNotMatch(migration, /UPDATE\s+conversations/i);
    });

    it('defines typed reply owner migration without historical backfill', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const migration = fs.readFileSync(
            path.join(repoRoot, 'db/migrations/172_reply_owner_typing_v1.sql'),
            'utf8'
        );

        assert.match(migration, /MIGRATION_KIND: schema/);
        assert.match(migration, /ADD COLUMN IF NOT EXISTS reply_owner_user_id INTEGER REFERENCES users\(id\) ON DELETE SET NULL/);
        assert.match(migration, /idx_conversations_reply_owner_user_waiting/);
        assert.match(migration, /WHERE reply_expected IS TRUE/);
        assert.doesNotMatch(migration, /UPDATE\s+conversations/i);
        assert.doesNotMatch(migration, /ALTER TABLE tasks/i);
    });

    it('wires Omni UI for disabled channels and truthful send feedback', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const omniHtml = fs.readFileSync(path.join(repoRoot, 'omni.html'), 'utf8');
        const omniRoute = fs.readFileSync(path.join(repoRoot, 'routes/omnichannel.js'), 'utf8');
        const chatPage = fs.readFileSync(path.join(repoRoot, 'js/chat-page.js'), 'utf8');

        assert.match(omniHtml, /id="omniSendTruth"/);
        assert.match(omniHtml, /SEND_DISABLED_CHANNELS = new Set\(\['binotel'\]\)/);
        assert.match(omniHtml, /sendTruthFromDurableStatus/);
        assert.match(omniHtml, /renderSendTruthState/);
        assert.match(omniHtml, /id="omniReplyExpected"/);
        assert.match(omniHtml, /const replyExpected = !!\(replyExpectedEl && replyExpectedEl\.checked\)/);
        assert.match(omniHtml, /reply_expected: replyExpected/);
        assert.match(omniHtml, /replyWaitingBadge/);
        assert.match(omniHtml, /omni-conv-waiting/);
        assert.match(omniHtml, /omni-reply-state/);
        assert.match(omniHtml, /channel_unavailable/);
        assert.match(omniRoute, /replyOwnerUserId = req\.user\?\.id \|\| null/);
        assert.match(omniRoute, /replyOwnerUserId,/);
        assert.match(omniHtml, /Провайдер прийняв запит/);
        // Channel accounts and bridge onboarding live on /omni; the team chat only redirects old links there.
        assert.match(omniHtml, /Viber Bot API/);
        assert.match(omniHtml, /viber_personal/);
        assert.match(omniHtml, /Привʼязати тестовий чат/);
        assert.match(chatPage, /function _redirectLegacyOmniPanelLink/);
        assert.doesNotMatch(chatPage, /_bridgeOnboardingHtml/);
        assert.match(chatPage, /_currentChannel\.sendCapable === false/);
    });

    it('defines the manual connection control-plane persistence surface', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const migration = fs.readFileSync(
            path.join(repoRoot, 'db/migrations/181_omni_provider_connections.sql'),
            'utf8'
        );
        const telegramPurposeMigration = fs.readFileSync(
            path.join(repoRoot, 'db/migrations/202_omni_telegram_binding_purpose.sql'),
            'utf8'
        );
        const accountsService = fs.readFileSync(path.join(repoRoot, 'services/omni-accounts.js'), 'utf8');
        const omniRoute = fs.readFileSync(path.join(repoRoot, 'routes/omnichannel.js'), 'utf8');

        assert.match(migration, /MIGRATION_KIND: schema/);
        assert.match(migration, /CREATE TABLE IF NOT EXISTS omni_provider_connections/);
        assert.match(migration, /credentials JSONB NOT NULL DEFAULT '\{\}'::jsonb/);
        assert.match(migration, /changed_by_user_id INTEGER REFERENCES users\(id\)/);
        assert.match(migration, /last_test_status/);
        assert.match(telegramPurposeMigration, /ADD COLUMN IF NOT EXISTS provider/);
        assert.match(telegramPurposeMigration, /ADD COLUMN IF NOT EXISTS purpose/);
        assert.match(telegramPurposeMigration, /needs_rebind/);
        assert.match(telegramPurposeMigration, /report_bot/);
        assert.match(accountsService, /encryptSecret/);
        assert.match(accountsService, /SECRET_PREFIX/);
        assert.match(accountsService, /setupFieldsForClient/);
        assert.match(accountsService, /resolveOmniRuntimeConfig/);
        assert.match(accountsService, /isTelegramInboxConnectionUsingToken/);
        assert.match(accountsService, /hasActiveTelegramInboxConnection/);
        assert.match(accountsService, /report_bot/);
        assert.match(accountsService, /repairTelegramLegacyBindings/);
        assert.match(accountsService, /channel: 'whatsapp'/);
        assert.match(accountsService, /WhatsApp Business Account ID/);
        assert.match(accountsService, /verifyWhatsApp/);
        assert.match(accountsService, /purposeLabel/);
        const server = fs.readFileSync(path.join(repoRoot, 'server.js'), 'utf8');
        assert.match(server, /telegramInboxOwnsGlobalBotToken/);
        assert.match(server, /return await isTelegramInboxConnectionUsingToken\(TELEGRAM_BOT_TOKEN\)/);
        assert.doesNotMatch(server, /hasActiveTelegramInboxConnection/);
        assert.match(server, /Skipping legacy Telegram webhook auto-setup/);
        assert.match(omniRoute, /requireAction\('omnichannel\.connections\.manage'\)/);
        assert.match(omniRoute, /\/accounts\/:channel\/test/);
        assert.match(omniRoute, /\/accounts\/:channel\/disconnect/);
        assert.match(omniRoute, /\/accounts\/telegram\/inbox\/test/);
        assert.match(omniRoute, /\/accounts\/telegram\/inbox\/disconnect/);
        assert.match(omniRoute, /auditConnectionAction\(req, 'disconnect'/);
    });

    it('wires the human-friendly connection center UX', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const omniHtml = fs.readFileSync(path.join(repoRoot, 'omni.html'), 'utf8');

        assert.match(omniHtml, /id="omniAccountSummary"/);
        assert.match(omniHtml, /id="omniConnectionModal"/);
        assert.match(omniHtml, /openConnectModal/);
        assert.match(omniHtml, /openDisconnectModal/);
        assert.match(omniHtml, /collectConnectionFields/);
        assert.match(omniHtml, /id="conn_sms_provider"/);
        assert.match(omniHtml, /data-provider-selector="sms"/);
        assert.match(omniHtml, /providerOptionsForAccount/);
        assert.match(omniHtml, /providerLabel/);
        assert.match(omniHtml, /Чого бракує/);
        assert.doesNotMatch(omniHtml, /<h1>OmniClaw/);
        assert.match(omniHtml, /Бот звітів/);
        assert.match(omniHtml, /accountPurposeNote/);
        assert.match(omniHtml, /data-account-action="test"/);
        assert.match(omniHtml, /data-account-action="disconnect"/);
        assert.match(omniHtml, /Відправка заблокована/);
        assert.match(omniHtml, /Наслідки відключення/);
        assert.match(omniHtml, /Порядок підключення/);
    });

    it('renders unique social channel identity in every Omni dialog row', () => {
        const repoRoot = path.resolve(__dirname, '..');
        const omniHtml = fs.readFileSync(path.join(repoRoot, 'omni.html'), 'utf8');

        assert.match(omniHtml, /CHANNEL_VISUALS/);
        assert.match(omniHtml, /telegram:\s*\{\s*key:\s*'telegram'/);
        assert.match(omniHtml, /viber:\s*\{\s*key:\s*'viber'/);
        assert.match(omniHtml, /sms:\s*\{\s*key:\s*'sms'/);
        assert.match(omniHtml, /facebook:\s*\{\s*key:\s*'facebook'/);
        assert.match(omniHtml, /instagram:\s*\{\s*key:\s*'instagram'/);
        assert.match(omniHtml, /whatsapp:\s*\{\s*key:\s*'whatsapp'/);
        assert.match(omniHtml, /binotel:\s*\{\s*key:\s*'binotel'/);
        assert.match(omniHtml, /const CHANNEL_ASSET_PATHS/);
        assert.match(omniHtml, /telegram:\s*'\/images\/omni-icons\/telegram\.png'/);
        assert.match(omniHtml, /report_bot:\s*'\/images\/omni-icons\/telegram\.png'/);
        assert.match(omniHtml, /instagram:\s*'\/images\/omni-icons\/instagram\.png'/);
        assert.match(omniHtml, /facebook:\s*'\/images\/omni-icons\/facebook\.png'/);
        assert.match(omniHtml, /viber:\s*'\/images\/omni-icons\/viber\.png'/);
        assert.match(omniHtml, /whatsapp:\s*'\/images\/omni-icons\/whatsapp\.png'/);
        assert.match(omniHtml, /function getChannelAsset/);
        assert.match(omniHtml, /provider\s*\|\|\s*''\)\.toLowerCase\(\)\.trim\(\)\s*===\s*'flysms'/);
        assert.match(omniHtml, /'\/images\/omni-icons\/sms-fly\.png'/);
        assert.match(omniHtml, /function renderChannelMark/);
        assert.match(omniHtml, /alt="" aria-hidden="true" decoding="async"/);
        assert.match(omniHtml, /omni-channel-dot--logo/);
        assert.match(omniHtml, /omni-channel-mark--sms-fly/);
        assert.doesNotMatch(omniHtml, /onerror\s*=/i, 'channel logos do not retry failed image requests');
        assert.match(omniHtml, /function renderChannelDot/);
        assert.match(omniHtml, /function renderChannelBadge/);
        assert.match(omniHtml, /renderChannelDot\(c\.channel,\s*c\.provider\)/);
        assert.doesNotMatch(omniHtml, /renderChannelBadge\(c\.channel,\s*'list'\)/, 'list uses one channel marker beside the avatar');
        assert.match(omniHtml, /renderChannelBadge\(conv\.channel,\s*'header',\s*conv\.provider\)/);
        assert.match(omniHtml, /renderChannelMark\(acc\.channel,\s*acc\.provider\)/);
        assert.match(omniHtml, /setConnectionTitle\(acc\.channel,\s*title,\s*provider\)/);
        assert.match(omniHtml, /omni-channel-badge--telegram/);
        assert.match(omniHtml, /omni-channel-dot--instagram/);
        assert.match(omniHtml, /omni-channel-dot--whatsapp/);
        // Channel identity is exposed through the visible channel filter and
        // the shared badge renderer; do not rely on hidden legacy filter hooks.
        assert.match(omniHtml, /<option value="whatsapp">WhatsApp<\/option>/);
    });
});
