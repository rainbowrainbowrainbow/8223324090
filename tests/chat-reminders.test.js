// Covers the bot switched on; tests/telegram-work-off.test.js covers it switched off.
process.env.TELEGRAM_WORK = 'on';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const TEST_JWT_SECRET = 'chat-reminders-secret';

let server;
let baseUrl;
let state;

const originalJwtSecret = process.env.JWT_SECRET;
const originalHermesTaskOutboxFlag = process.env.HERMES_TASK_OUTBOX_ENABLED;

function listen(app) {
    return new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => {
            resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` });
        });
    });
}

function close(s) {
    return new Promise((resolve, reject) => {
        s.close(err => err ? reject(err) : resolve());
    });
}

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../routes/chat',
        '../services/chatService',
        '../services/websocket',
        '../services/chat-bot',
        '../services/guardian',
        '../services/linkPreview',
        '../services/gamification',
        '../services/taskEngine',
        '../services/notificationOutbox',
        '../services/companyWorkingHours',
        '../services/cache'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function tokenFor(role = 'creator', id = 1) {
    return jwt.sign(
        { id, userId: id, username: `${role}-${id}`, name: `${role} User`, role },
        TEST_JWT_SECRET,
        { expiresIn: '1h' }
    );
}

async function request(method, path, body, { role = 'creator', userId = 1 } = {}) {
    const headers = { Authorization: `Bearer ${tokenFor(role, userId)}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

function normalizeSql(sql) {
    return String(sql).replace(/\s+/g, ' ').trim();
}

function resetState() {
    state = {
        memberships: new Set(['10:1']),
        messages: new Map([[500, { id: 500, channel_id: 10, content: 'contract follow-up' }]]),
        tasks: [],
        nextTaskId: 700,
        tx: [],
        locks: [],
        taskInserts: [],
        outboxInserts: [],
        logInserts: [],
        fallbackInserts: [],
        queries: [],
        failTaskLog: false,
        workingHours: null,
        reminders: [],
        releases: 0
    };
}

function createFakePool() {
    async function rootQuery(sql, params = []) {
        const text = normalizeSql(sql);
        state.queries.push({ text, params, root: true });
        const access = parkChatFixtureQuery(text, params, {
            isMember: (channelId, userId) => state.memberships.has(`${channelId}:${userId}`) });
        if (access) return access;

        if (/FROM settings WHERE key/i.test(text)) {
            assert.deepEqual(params, ['company_working_hours']);
            return { rows: state.workingHours ? [{ value: JSON.stringify(state.workingHours) }] : [] };
        }
        if (/FROM tasks t JOIN LATERAL/i.test(text)) {
            const [userId, channelId, closed] = params;
            return {
                rows: state.reminders.filter(row => row.owner === userId && row.channel === channelId && !closed.includes(row.status))
            };
        }

        if (/UPDATE employee_profiles SET last_activity_at/i.test(text) ||
            /UPDATE users SET last_seen_at/i.test(text)) {
            return { rows: [], rowCount: 0 };
        }

        if (/INSERT INTO tasks \(title, description, deadline, priority, status, created_by, category\)/i.test(text)) {
            state.fallbackInserts.push({ text, params });
            throw new Error('legacy fallback insert should not be used');
        }

        throw new Error(`Unexpected root query: ${text}`);
    }

    return {
        query: rootQuery,
        connect: async () => {
            const pendingTasks = [];
            return {
                query: async (sql, params = []) => {
                    const text = normalizeSql(sql);
                    state.queries.push({ text, params, root: false });

                    if (text === 'BEGIN') {
                        state.tx.push('BEGIN');
                        return { rows: [], rowCount: 0 };
                    }
                    if (text === 'COMMIT') {
                        state.tx.push('COMMIT');
                        state.tasks.push(...pendingTasks);
                        pendingTasks.length = 0;
                        return { rows: [], rowCount: 0 };
                    }
                    if (text === 'ROLLBACK') {
                        state.tx.push('ROLLBACK');
                        pendingTasks.length = 0;
                        return { rows: [], rowCount: 0 };
                    }
                    if (/pg_advisory_xact_lock/i.test(text)) {
                        state.locks.push(params);
                        return { rows: [{ ok: true }], rowCount: 1 };
                    }
                    if (/FROM tasks WHERE source_type = 'chat_reminder'/i.test(text)) {
                        const existing = state.tasks.find(task =>
                            task.source_type === 'chat_reminder' &&
                            task.source_id === params[0] &&
                            !['done', 'archived', 'cancelled'].includes(task.status)
                        );
                        return { rows: existing ? [{ id: existing.id }] : [], rowCount: existing ? 1 : 0 };
                    }
                    if (/INSERT INTO tasks \(/i.test(text) && /source_type, source_id/i.test(text)) {
                        const row = {
                            id: state.nextTaskId++,
                            title: params[0],
                            description: params[1],
                            deadline: params[2],
                            created_by: params[3],
                            assigned_to: params[3],
                            owner: params[3],
                            owner_user_id: params[4],
                            created_by_user_id: params[4],
                            source_type: 'chat_reminder',
                            source_id: params[6],
                            status: 'todo',
                            task_mode: 'personal',
                            task_kind: 'reminder',
                            visibility: 'private',
                            workflow_state: 'inbox',
                            remind_at: params[2],
                            source_module: 'chat'
                        };
                        pendingTasks.push(row);
                        state.taskInserts.push(row);
                        return { rows: [row], rowCount: 1 };
                    }
                    if (/INSERT INTO notification_outbox/i.test(text)) {
                        const row = {
                            id: state.outboxInserts.length + 1,
                            event_id: params[0],
                            task_id: params[1],
                            owner_user_id: params[2],
                            event_type: params[3],
                            payload_json: params[4],
                            payload_hash: params[5],
                            status: 'pending',
                            attempts: 0,
                            available_at: params[6],
                            created_at: new Date().toISOString(),
                            updated_at: new Date().toISOString()
                        };
                        state.outboxInserts.push(row);
                        return { rows: [row], rowCount: 1 };
                    }
                    if (/INSERT INTO task_logs/i.test(text)) {
                        if (state.failTaskLog) throw new Error('simulated task log failure');
                        state.logInserts.push({ params });
                        return { rows: [], rowCount: 1 };
                    }

                    throw new Error(`Unexpected tx query: ${text}`);
                },
                release: () => {
                    state.releases += 1;
                }
            };
        }
    };
}

function fakeChatService() {
    return {
        isMember: async (channelId, userId) => state.memberships.has(`${channelId}:${userId}`),
        ensureDefaultMemberships: async () => {},
        getChannels: async () => [],
        updateActivityStats: async () => {}
    };
}

describe('chat reminder idempotency', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        process.env.HERMES_TASK_OUTBOX_ENABLED = 'true';
        resetState();
        clearModules();

        const pool = createFakePool();
        installMock('../db', { pool, query: pool.query.bind(pool) });
        installMock('../services/chatService', { ...fakeChatService(), getMessageById: async id => state.messages.get(Number(id)) || null });
        installMock('../services/websocket', {
            broadcastToChannel: () => {},
            sendToUser: () => {},
            getOnlineUserIds: () => [],
            getLastSeen: () => null
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', { preCheckMessage: async () => ({ blocked: false }) });
        installMock('../services/linkPreview', { fetchPreview: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });
        installMock('../services/taskEngine', {
            createTask: async () => {
                throw new Error('chat reminders should not use ambiguous kleshnya fallback path');
            }
        });

        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));

        ({ server, baseUrl } = await listen(app));
    });

    beforeEach(() => {
        resetState();
    });

    after(async () => {
        if (server) await close(server);
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        if (originalHermesTaskOutboxFlag === undefined) delete process.env.HERMES_TASK_OUTBOX_ENABLED;
        else process.env.HERMES_TASK_OUTBOX_ENABLED = originalHermesTaskOutboxFlag;
        clearModules();
    });

    it('reuses an active reminder task for duplicate message/user/time submissions', async () => {
        const remindAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

        const first = await request('POST', '/api/chat/messages/500/remind', { remindAt });
        const second = await request('POST', '/api/chat/messages/500/remind', { remindAt });

        assert.equal(first.status, 200, JSON.stringify(first.data));
        assert.equal(first.data.success, true);
        assert.equal(first.data.duplicate, false);
        assert.equal(second.status, 200, JSON.stringify(second.data));
        assert.equal(second.data.success, true);
        assert.equal(second.data.duplicate, true);
        assert.equal(second.data.taskId, first.data.taskId);
        assert.equal(second.data.sourceId, first.data.sourceId);
        assert.equal(state.taskInserts.length, 1);
        assert.equal(state.taskInserts[0].owner_user_id, 1);
        assert.equal(state.taskInserts[0].visibility, 'private');
        assert.equal(state.taskInserts[0].remind_at, remindAt);
        assert.equal(state.outboxInserts.length, 1);
        assert.equal(state.outboxInserts[0].task_id, first.data.taskId);
        assert.equal(state.outboxInserts[0].owner_user_id, 1);
        assert.equal(state.outboxInserts[0].event_type, 'task_created');
        assert.equal(state.outboxInserts[0].status, 'pending');
        assert.equal(state.logInserts.length, 1);
        assert.equal(state.fallbackInserts.length, 0);
        assert.deepEqual(state.tx, ['BEGIN', 'COMMIT', 'BEGIN', 'COMMIT']);
    });

    it('«За тиждень» is the start of the working day, also after the hours are changed', async () => {
        const { weekReminderAt } = require('../services/companyWorkingHours');
        const { settingsCache } = require('../services/cache');
        const hours = { weekday: { start: '09:15', end: '18:00' }, weekend: { start: '11:45', end: '17:00' } };
        settingsCache.invalidate('company_working_hours');
        const standard = await request('POST', '/api/chat/messages/500/remind', { when: 'week' });
        state.workingHours = hours;
        settingsCache.invalidate('company_working_hours');
        const changed = await request('POST', '/api/chat/messages/500/remind', { when: 'week' });
        settingsCache.invalidate('company_working_hours');

        assert.equal(standard.status, 200, JSON.stringify(standard.data));
        const kyiv = iso => new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
        assert.match(kyiv(standard.data.remindAt), /^1[02]:00$/);
        assert.match(kyiv(changed.data.remindAt), /^(09:15|11:45)$/);
        assert.equal(changed.data.remindAt, weekReminderAt(hours).toISOString());
        assert.equal(state.taskInserts[1].remind_at, changed.data.remindAt);
    });

    it('lists only the caller\'s own open reminders of a channel they belong to', async () => {
        const row = (id, extra) => ({
            id, owner: 1, channel: 10, status: 'todo', remind_at: new Date('2026-12-25T10:00:00Z'),
            message_id: 500, seq: 4, available: true, content: 'contract follow-up', file_name: null, ...extra
        });
        state.reminders = [row(1), row(2, { owner: 2 }), row(3, { channel: 99 }), row(4, { status: 'done' }),
            row(5, { available: false, content: 'removed text' }), row(6, { content: '', file_name: 'plan.pdf' })];
        const own = await request('GET', '/api/chat/channels/10/reminders');

        assert.equal(own.status, 200, JSON.stringify(own.data));
        assert.deepEqual(own.data.map(item => [item.taskId, item.text]), [[1, 'contract follow-up'], [5, ''], [6, 'plan.pdf']]);
        assert.deepEqual(own.data[0], {
            taskId: 1, messageId: 500, seq: 4, remindAt: '2026-12-25T10:00:00.000Z', available: true, text: 'contract follow-up'
        });
        assert.equal((await request('GET', '/api/chat/channels/10/reminders', undefined, { userId: 2 })).status, 403);
    });

    it('allows distinct reminder times for the same message and user', async () => {
        const firstAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const secondAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

        const first = await request('POST', '/api/chat/messages/500/remind', { remindAt: firstAt });
        const second = await request('POST', '/api/chat/messages/500/remind', { remindAt: secondAt });

        assert.equal(first.status, 200, JSON.stringify(first.data));
        assert.equal(second.status, 200, JSON.stringify(second.data));
        assert.equal(first.data.duplicate, false);
        assert.equal(second.data.duplicate, false);
        assert.notEqual(second.data.sourceId, first.data.sourceId);
        assert.equal(state.taskInserts.length, 2);
    });

    it('does not read a deleted, scheduled or expired message into a task', async () => {
        const remindAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const hidden = [{ deleted_at: new Date() }, { is_scheduled: true }, { expires_at: new Date(Date.now() - 1000) }];
        for (const state_ of hidden) {
            state.messages.set(501, { id: 501, channel_id: 10, content: 'hidden text', ...state_ });
            const res = await request('POST', '/api/chat/messages/501/remind', { remindAt });
            assert.equal(res.status, 404, JSON.stringify(res.data));
        }
        state.messages.set(502, { id: 502, channel_id: 99, content: 'foreign text' });
        assert.equal((await request('POST', '/api/chat/messages/502/remind', { remindAt })).status, 403);
        assert.equal(state.taskInserts.length, 0);
    });

    it('rolls back and does not use legacy fallback after ambiguous partial failures', async () => {
        state.failTaskLog = true;
        const remindAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

        const res = await request('POST', '/api/chat/messages/500/remind', { remindAt });

        assert.equal(res.status, 500, JSON.stringify(res.data));
        assert.equal(state.taskInserts.length, 1);
        assert.equal(state.tasks.length, 0);
        assert.equal(state.fallbackInserts.length, 0);
        assert.deepEqual(state.tx, ['BEGIN', 'ROLLBACK']);
        assert.equal(state.releases, 1);
    });
});
