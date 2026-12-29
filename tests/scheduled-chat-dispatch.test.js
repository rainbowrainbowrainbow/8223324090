const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

let state;

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../services/scheduler',
        '../services/websocket',
        '../services/chatService',
        '../services/chatPush',
        '../services/chatMessageEffects',
        '../services/telegram',
        '../services/booking',
        '../services/backup',
        '../services/templates',
        '../services/chatScheduledAccess',
        '../services/parkWorkModuleAccess',
        '../services/parkChatAccess'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function normalizeSql(sql) {
    return String(sql).replace(/\s+/g, ' ').trim();
}

function resetState() {
    const due = new Date(Date.now() - 60 * 1000).toISOString();
    state = {
        messages: [
            { id: 1, channel_id: 10, user_id: 7, seq: 1, content: 'first scheduled', is_scheduled: true, scheduled_at: due, deleted_at: null },
            { id: 2, channel_id: 10, user_id: 7, seq: 2, content: 'second scheduled', is_scheduled: true, scheduled_at: due, deleted_at: null }
        ],
        tx: [],
        claimQueries: [],
        rootQueries: [],
        broadcasts: [],
        pushes: [],
        authorEvents: [],
        effects: [],
        failMentions: false,
        releases: 0,
        failClaim: false,
        failBroadcast: false,
        senderAllowed: true,
        channelAllowed: true,
        announceChannel: false,
        sender: { id: 7 }
    };
}

function createFakePool() {
    async function rootQuery(sql, params = []) {
        const text = normalizeSql(sql);
        state.rootQueries.push({ text, params });

        throw new Error(`Unexpected root query: ${text}`);
    }

    async function txQuery(sql, params = []) {
        const text = normalizeSql(sql);
        if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
            state.tx.push(text);
            return { rows: [], rowCount: 0 };
        }
        if (text.startsWith('SELECT DISTINCT channel_id FROM chat_messages')) return { rows: [{ channel_id: 10 }] };
        if (text.startsWith('SELECT pg_advisory_xact_lock')) {
            assert.deepEqual(params, [10]);
            return { rows: [] };
        }
        if (text.startsWith('SELECT DISTINCT user_id FROM chat_messages')) {
            return { rows: state.senderAllowed ? [{ user_id: 7 }] : [] };
        }

        if (text === 'SELECT id FROM chat_channels WHERE is_announce IS TRUE') {
            return { rows: state.announceChannel ? [{ id: 10 }] : [] };
        }

        if (/WITH due AS/i.test(text) && /FOR UPDATE OF cm SKIP LOCKED/i.test(text) && /UPDATE chat_messages cm SET is_scheduled = false/i.test(text)) {
            state.claimQueries.push({ text, params });
            if (state.failClaim) throw new Error('simulated claim failure');
            const [now, limit] = params;
            const permitted = JSON.parse(params[2]);
            const rows = state.messages
                .filter(row => row.is_scheduled === true && row.scheduled_at <= now && row.deleted_at === null
                    && permitted.some(actor => actor.user_id === row.user_id && actor.channel_ids.includes(row.channel_id)))
                .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at) || a.id - b.id)
                .slice(0, limit)
                .map(row => {
                    row.is_scheduled = false;
                    return { ...row };
                });
            return { rows, rowCount: rows.length };
        }

        throw new Error(`Unexpected tx query: ${text}`);
    }

    return {
        query: rootQuery,
        connect: async () => ({
            query: txQuery,
            release: () => {
                state.releases += 1;
            }
        })
    };
}

function loadScheduler() {
    clearModules();
    installMock('../db', { pool: createFakePool() });
    installMock('../services/parkWorkModuleAccess', { loadParkWorkParticipants: async () =>
        state.senderAllowed ? new Map([[7, state.sender]]) : new Map() });
    installMock('../services/parkChatAccess', { loadReadableParkChatChannelIds: async () =>
        state.channelAllowed ? new Set([10]) : new Set() });
    installMock('../services/websocket', {
        broadcastToChannel: (channelId, eventType, payload) => {
            if (state.failBroadcast) throw new Error('simulated broadcast failure');
            state.broadcasts.push({ channelId, eventType, payload });
        },
        sendToUser: (...args) => state.authorEvents.push(args)
    });
    installMock('../services/chatPush', { sendPushToChannel: async (...args) => { state.pushes.push(args); } });
    installMock('../services/chatService', {
        loadFullMessage: async (db, id) => {
            const row = state.messages.find(item => item.id === Number(id));
            return row && {
                id: row.id, channelId: row.channel_id, content: row.content,
                username: 'scheduler-user', replyTo: row.reply_to || null
            };
        },
        storeMentions: async (db, { messageId }) => {
            if (state.failMentions) throw new Error('simulated mention failure');
            return messageId === 1 ? [8] : [];
        }
    });
    installMock('../services/chatMessageEffects', {
        runChatMessageEffects: async event => { state.effects.push(event); }
    });
    installMock('../services/telegram', {
        sendTelegramMessage: async () => ({ ok: true }),
        getConfiguredChatId: async () => null,
        telegramRequest: async () => ({ ok: true }),
        scheduleAutoDelete: async () => {}
    });
    installMock('../services/booking', {
        ensureDefaultLines: async () => {},
        getKyivDate: () => new Date(),
        getKyivDateStr: () => '2026-05-11',
        getKyivTimeStr: () => '12:00',
        timeToMinutes: () => 0,
        minutesToTime: () => '00:00'
    });
    installMock('../services/backup', { sendBackupToTelegram: async () => ({ ok: true }) });
    installMock('../services/templates', { formatAfishaBlock: () => '' });
    return require('../services/scheduler');
}

describe('scheduled chat message dispatch atomic claim', () => {
    beforeEach(() => {
        resetState();
    });

    afterEach(() => {
        clearModules();
    });

    it('claims due scheduled messages with one SKIP LOCKED update before broadcasting', async () => {
        const scheduler = loadScheduler();

        await scheduler.checkScheduledChatMessages();

        assert.equal(state.claimQueries.length, 1);
        assert.match(state.claimQueries[0].text, /FOR UPDATE OF cm SKIP LOCKED/i);
        assert.match(state.claimQueries[0].text, /UPDATE chat_messages cm SET is_scheduled = false/i);
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.releases, 1);
        assert.match(state.claimQueries[0].text, /created_at = NOW\(\)/, 'the message carries the time it was really sent');
        assert.equal(state.broadcasts.length, 2);
        assert.deepEqual(state.pushes.map(args => [args[0], args[1], args[3].content]), [
            [10, 7, 'first scheduled'],
            [10, 7, 'second scheduled']
        ], 'recipients get the same push as for a normal message');
        assert.deepEqual(state.authorEvents.map(args => [String(args[0]), args[1], args[2]]),
            Array(2).fill(['7', 'chat:scheduled-changed', { channelId: 10 }]));
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [false, false]);

        await scheduler.checkScheduledChatMessages();

        assert.equal(state.claimQueries.length, 2);
        assert.equal(state.broadcasts.length, 2);
        assert.equal(state.pushes.length, 2);
    });

    it('gives a scheduled message the same follow-up as a normal one, on behalf of its author', async () => {
        state.messages[0].reply_to = 5;
        const scheduler = loadScheduler();

        await scheduler.checkScheduledChatMessages();

        assert.deepEqual(state.effects.map(event => [event.channelId, event.message.id, event.actor, event.mentionedUserIds]), [
            [10, 1, { id: 7 }, [8]],
            [10, 2, { id: 7 }, []]
        ]);
        assert.equal(state.broadcasts[0].payload.message.replyTo, 5, 'the quote goes out with the message');
        assert.match(state.claimQueries[0].text, /reply_to = \(SELECT quoted\.id .*quoted\.channel_id = cm\.channel_id AND quoted\.deleted_at IS NULL/,
            'a quote deleted while the message waited is dropped');
    });

    it('delivers every message when mentions cannot be stored', async () => {
        state.failMentions = true;
        const scheduler = loadScheduler();

        await scheduler.checkScheduledChatMessages();

        assert.equal(state.broadcasts.length, 2);
        assert.deepEqual(state.effects.map(event => event.mentionedUserIds), [[], []]);
    });

    it('rolls back claim failure so scheduled messages can be retried', async () => {
        state.failClaim = true;
        const scheduler = loadScheduler();

        await scheduler.checkScheduledChatMessages();

        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.releases, 1);
        assert.equal(state.broadcasts.length, 0);
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [true, true]);
    });

    it('leaves queued messages unpublished when sender or channel access is revoked', async () => {
        const scheduler = loadScheduler();
        state.senderAllowed = false;
        await scheduler.checkScheduledChatMessages();
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [true, true]);
        assert.equal(state.broadcasts.length, 0);
        state.senderAllowed = true;
        state.channelAllowed = false;
        await scheduler.checkScheduledChatMessages();
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [true, true]);
        assert.equal(state.broadcasts.length, 0);
        state.channelAllowed = true;
        await scheduler.checkScheduledChatMessages();
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [false, false]);
        assert.equal(state.broadcasts.length, 2);
    });

    it('holds an announce-channel message while its author lacks the posting right', async () => {
        const scheduler = loadScheduler();
        state.announceChannel = true;
        state.sender = { id: 7, role: 'animator' };
        await scheduler.checkScheduledChatMessages();
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [true, true]);
        assert.equal(state.broadcasts.length, 0);

        state.sender = { id: 7, role: 'admin' };
        await scheduler.checkScheduledChatMessages();
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [false, false]);
        assert.equal(state.broadcasts.length, 2);
    });

    it('does not retry already claimed messages after websocket broadcast failure', async () => {
        state.failBroadcast = true;
        const scheduler = loadScheduler();

        await scheduler.checkScheduledChatMessages();

        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT']);
        assert.equal(state.broadcasts.length, 0);
        assert.deepEqual(state.messages.map(row => row.is_scheduled), [false, false]);

        state.failBroadcast = false;
        await scheduler.checkScheduledChatMessages();

        assert.equal(state.claimQueries.length, 2);
        assert.equal(state.broadcasts.length, 0);
    });
});
