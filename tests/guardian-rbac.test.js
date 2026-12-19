const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const TEST_JWT_SECRET = 'guardian-rbac-test-secret';
const originalJwtSecret = process.env.JWT_SECRET;

let server;
let baseUrl;
let state;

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
        '../routes/guardian',
        '../services/guardian',
        '../services/eventBus',
        '../services/guardianDelivery'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function resetState() {
    state = {
        users: new Map(),
        mutes: [
            { id: 1, channel_id: 10, user_id: 1, username: 'owner', display_name: 'Owner', channel_name: 'Ops', reason: 'admin mute', muted_until: new Date(Date.now() + 60000).toISOString(), created_at: new Date().toISOString() },
            { id: 2, channel_id: 10, user_id: 2, username: 'animator', display_name: 'Animator', channel_name: 'Ops', reason: 'own mute', muted_until: new Date(Date.now() + 60000).toISOString(), created_at: new Date().toISOString() }
        ],
        writes: [],
        guardianActions: [
            { id: 100, action_type: 'mute', channel_id: 10, target_user_id: 1, details: { username: 'owner' } },
            { id: 101, action_type: 'mute', channel_id: 10, target_user_id: 2, details: { username: 'animator' } }
        ],
        outbox: [],
        clearMuteCalls: [],
        directorAlerts: [],
        reportGenerations: [],
        commandCalls: [],
        emergencyStop: false
    };
}

function tokenFor(role = 'creator', userId = 1) {
    state.users.set(userId, {
        id: userId,
        username: `${role}-${userId}`,
        name: `${role} ${userId}`,
        role,
        extra_roles: [],
        page_allowlist: [],
        page_denylist: [],
        action_allowlist: [],
        action_denylist: [],
        business_contexts: ['event_genix'],
        default_business_context: 'event_genix',
        is_active: true,
        session_revoked_at: null
    });
    return jwt.sign(
        { id: userId, userId, username: `${role}-${userId}`, name: `${role} ${userId}`, role },
        TEST_JWT_SECRET,
        { expiresIn: '1h' }
    );
}

function auth(role = 'creator', userId = 1) {
    return { Authorization: `Bearer ${tokenFor(role, userId)}` };
}

async function request(method, pathname, body, role = 'creator', userId = 1) {
    const res = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: {
            ...auth(role, userId),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

function fakePool() {
    const pool = {
        async query(sql, params = []) {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) {
                state.writes.push({ type: text.toLowerCase() });
                return { rows: [], rowCount: 0 };
            }
            if (text.startsWith('SELECT pg_advisory_xact_lock')) {
                state.writes.push({ type: 'advisory-lock', params });
                return { rows: [], rowCount: 1 };
            }
            if (text.startsWith('UPDATE employee_profiles') || text.startsWith('UPDATE users SET last_seen_at')) {
                return { rows: [], rowCount: 0 };
            }
            if (text.startsWith('SELECT is_active, session_revoked_at,') && text.includes('FROM users WHERE id = $1')) {
                const user = state.users.get(Number(params[0]));
                return { rows: user ? [{
                    is_active: user.is_active,
                    session_revoked_at: user.session_revoked_at,
                    session_revoked_at_ms: user.session_revoked_at ? new Date(user.session_revoked_at).getTime() : null
                }] : [], rowCount: user ? 1 : 0 };
            }
            if (text.startsWith('SELECT id, username, role,') && text.includes('FROM users WHERE id = $1')) {
                const user = state.users.get(Number(params[0]));
                return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
            }
            if (text.includes('FROM organization_memberships om') || text.includes('FROM businesses b')) {
                // These RBAC fixtures represent accounts before organization bootstrap.
                return { rows: [], rowCount: 0 };
            }

            if (text.includes('FROM chat_mutes cm')) {
                const rows = text.includes('cm.user_id = $1')
                    ? state.mutes.filter(m => String(m.user_id) === String(params[0]))
                    : state.mutes;
                return { rows, rowCount: rows.length };
            }
            if (text.startsWith('SELECT channel_id, user_id FROM chat_mutes')) {
                const mute = state.mutes.find(m => String(m.id) === String(params[0]));
                return { rows: mute ? [mute] : [], rowCount: mute ? 1 : 0 };
            }
            if (text.startsWith('UPDATE chat_mutes SET muted_until')) {
                state.writes.push({ type: 'unmute', id: params[0] });
                return { rows: [], rowCount: 1 };
            }
            if (text.startsWith('SELECT id, details FROM guardian_actions')) {
                const [actionType, channelId, targetUserId, idempotencyKey] = params;
                const row = state.guardianActions.find(action =>
                    action.action_type === actionType &&
                    String(action.channel_id ?? '') === String(channelId ?? '') &&
                    String(action.target_user_id ?? '') === String(targetUserId ?? '') &&
                    action.details?.idempotencyKey === idempotencyKey
                );
                return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
            }
            if (text.startsWith('SELECT DISTINCT user_id')) {
                const rows = state.guardianActions
                    .filter(action => action.action_type === 'mute' && String(action.channel_id) === String(params[0]))
                    .map(action => ({ user_id: action.target_user_id, username: action.details?.username }))
                    .filter(row => row.user_id)
                    .slice(0, 2);
                return { rows, rowCount: rows.length };
            }
            if (text.startsWith('INSERT INTO chat_mutes')) {
                state.writes.push({ type: 'mute-create', params });
                state.mutes.push({
                    id: state.mutes.length + 1,
                    channel_id: params[0],
                    user_id: params[1],
                    reason: params[2],
                    muted_until: new Date(Date.now() + 600000).toISOString()
                });
                return { rows: [], rowCount: 1 };
            }
            if (text.startsWith('UPDATE chat_channels SET')) {
                state.writes.push({ type: 'toggle', params });
                return { rows: [], rowCount: 1 };
            }
            if (text.startsWith('INSERT INTO guardian_rules')) {
                state.writes.push({ type: 'rule-create', params });
                return { rows: [{ id: 1, rule_type: params[0], name: params[1], pattern: params[2], action: params[3], severity: params[4], is_active: true }], rowCount: 1 };
            }
            if (text.startsWith('INSERT INTO guardian_actions')) {
                let details = params[params.length - 1];
                if (typeof details === 'string') {
                    try { details = JSON.parse(details); } catch {}
                }
                state.guardianActions.push({
                    id: state.guardianActions.length + 1,
                    action_type: params[0],
                    channel_id: params[1],
                    target_user_id: params[2],
                    details
                });
                state.writes.push({ type: 'guardian-action', params });
                return { rows: [], rowCount: 1 };
            }
            if (text.startsWith('INSERT INTO outbox_events')) {
                const row = {
                    aggregate_type: params[0],
                    aggregate_id: params[1],
                    event_type: params[2],
                    payload: typeof params[3] === 'string' ? JSON.parse(params[3]) : params[3],
                    idempotency_key: params[4]
                };
                if (!state.outbox.some(item => item.idempotency_key === row.idempotency_key)) {
                    state.outbox.push(row);
                }
                state.writes.push({ type: 'outbox-event', params });
                return { rows: [], rowCount: 1 };
            }
            if (text.startsWith('SELECT action_type, COUNT')) {
                return { rows: [{ action_type: 'mute', cnt: '1' }], rowCount: 1 };
            }
            if (text.startsWith('SELECT COUNT(*) cnt FROM chat_mutes')) {
                return { rows: [{ cnt: String(state.mutes.length) }], rowCount: 1 };
            }
            if (text.startsWith('SELECT COUNT(*)')) {
                return { rows: [{ total_messages: '0', total_mutes: '0', total_masks: '0', total_conflicts: '0', active_channels: '0', health_avg: null, mood_avg: null }], rowCount: 1 };
            }
            if (text.startsWith('SELECT id, level')) {
                return { rows: [{ id: 1, level: 1, name: 'Low', threshold: 1, action: 'watch', mute_duration_minutes: 1, notify_telegram: false, is_active: true }], rowCount: 1 };
            }

            return { rows: [], rowCount: 0 };
        },
        async connect() {
            return {
                query: pool.query.bind(pool),
                release: () => {}
            };
        }
    };
    return pool;
}

function fakeGuardianService() {
    return {
        generateDailyReport: async (channelId, date) => {
            state.reportGenerations.push({ channelId, date });
            return { id: 1 };
        },
        runDailyReports: async () => {
            state.reportGenerations.push({ all: true });
        },
        ensureGuardianMemberships: async () => {},
        getMood: () => ({ emoji: 'ok', label: 'OK' }),
        getGuardianState: () => ({ mood: 'ok', memory: {} }),
        clearMuteCache: (channelId, userId) => state.clearMuteCalls.push({ channelId, userId }),
        alertDirector: async content => {
            state.directorAlerts.push(content);
        },
        setEmergencyStop: stop => { state.emergencyStop = !!stop; },
        getEmergencyStop: () => state.emergencyStop,
        getChannelSettings: async channelId => ({ guardian_enabled: true, contour2_enabled: false, channelId }),
        invalidateChannelSettingsCache: channelId => state.writes.push({ type: 'invalidate-settings', channelId }),
        alertDirectorTelegram: () => {},
        handleGuardianCommand: async (channelId, userId, username, commandText, isAdmin) => {
            state.commandCalls.push({ channelId, userId, username, commandText, isAdmin });
            return { handled: true, response: isAdmin ? 'admin-ok' : 'user-ok' };
        },
        calculateChannelHealth: async () => ({ score: 100, level: 'green', factors: {}, trend: 'stable' }),
        getChannelMoodSummary: async () => ({ avgScore: 0, distribution: {} }),
        getUserMoodProfile: async () => ({ avgScore: 0 }),
        generateWeeklyReport: async () => ({ id: 1 }),
        getActivityHeatmap: async () => [],
        getTrustScore: async () => ({ trustScore: 100, level: 'trusted' }),
        updateTrustScore: async () => ({}),
        checkEscalation: async () => null
    };
}

describe('Guardian route RBAC', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        resetState();
        clearModules();

        const pool = fakePool();
        installMock('../db', { pool, query: pool.query.bind(pool) });
        installMock('../services/guardian', fakeGuardianService());

        const app = express();
        app.use(express.json());
        app.use('/api/guardian', require('../routes/guardian'));

        ({ server, baseUrl } = await listen(app));
    });

    beforeEach(() => {
        resetState();
    });

    after(async () => {
        if (server) await close(server);
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    it('blocks non-admin roles from Guardian admin/control endpoints before side effects', async () => {
        const cases = [
            ['POST', '/api/guardian/reports/generate', { channelId: 1 }],
            ['GET', '/api/guardian/actions'],
            ['GET', '/api/guardian/stats'],
            ['POST', '/api/guardian/rules', { name: 'rule', action: 'watch' }],
            ['POST', '/api/guardian/action', { action: 'watch', channelId: 1 }],
            ['GET', '/api/guardian/state'],
            ['GET', '/api/guardian/mood/team'],
            ['GET', '/api/guardian/analytics/overview'],
            ['GET', '/api/guardian/trust'],
            ['GET', '/api/guardian/escalation'],
            ['POST', '/api/guardian/weekly-reports/generate']
        ];

        for (const [method, pathname, body] of cases) {
            const res = await request(method, pathname, body, 'manager', 20);
            assert.equal(res.status, 403, `${method} ${pathname}`);
        }
        assert.deepEqual(state.reportGenerations, []);
        assert.deepEqual(state.writes, []);
    });

    it('allows explicit Guardian admin roles without expanding manager-up legacy roles', async () => {
        const stats = await request('GET', '/api/guardian/stats', undefined, 'admin', 3);
        assert.equal(stats.status, 200);

        const rule = await request('POST', '/api/guardian/rules', { name: 'safe rule', action: 'watch' }, 'admin', 3);
        assert.equal(rule.status, 200);
        assert.equal(state.writes.some(w => w.type === 'rule-create'), true);

        const manager = await request('POST', '/api/guardian/rules', { name: 'manager rule', action: 'watch' }, 'manager', 20);
        assert.equal(manager.status, 403);
    });

    it('has no word-list endpoints left, even for an admin', async () => {
        for (const [method, pathname] of [['GET', '/api/guardian/whitelist'], ['POST', '/api/guardian/whitelist'], ['DELETE', '/api/guardian/whitelist/1']]) {
            const res = await request(method, pathname, method === 'POST' ? { word: 'x' } : undefined, 'admin', 3);
            assert.equal(res.status, 404, `${method} ${pathname}`);
        }
    });

    it('treats repeated director mute_both actions as stale taps without duplicate mutes', async () => {
        let res = await request('POST', '/api/guardian/action', { action: 'mute_both', channelId: 10 }, 'director', 2);
        assert.equal(res.status, 200);
        assert.equal(state.writes.filter(w => w.type === 'mute-create').length, 2);
        assert.equal(state.guardianActions.filter(a => a.action_type === 'director_mute_both').length, 1);

        res = await request('POST', '/api/guardian/action', { action: 'mute_both', channelId: 10 }, 'director', 2);
        assert.equal(res.status, 200);
        assert.equal(res.data.duplicate, true);
        assert.equal(state.writes.filter(w => w.type === 'mute-create').length, 2);
        assert.equal(state.guardianActions.filter(a => a.action_type === 'director_mute_both').length, 1);
    });

    it('claims repeated director warnings before sending duplicate alert side effects', async () => {
        let res = await request('POST', '/api/guardian/action', {
            action: 'warn',
            channelId: 10,
            userId: 2,
            username: 'animator'
        }, 'director', 2);
        assert.equal(res.status, 200);
        assert.equal(state.directorAlerts.length, 0);
        assert.equal(state.outbox.filter(event => event.event_type === 'guardian.director_dm.requested').length, 1);
        assert.equal(state.guardianActions.filter(a => a.action_type === 'director_warn').length, 1);

        res = await request('POST', '/api/guardian/action', {
            action: 'warn',
            channelId: 10,
            userId: 2,
            username: 'animator'
        }, 'director', 2);
        assert.equal(res.status, 200);
        assert.equal(res.data.duplicate, true);
        assert.equal(state.directorAlerts.length, 0);
        assert.equal(state.outbox.filter(event => event.event_type === 'guardian.director_dm.requested').length, 1);
        assert.equal(state.guardianActions.filter(a => a.action_type === 'director_warn').length, 1);
    });

    it('treats actionToken controls as single-use while allowing separate alerts to use separate tokens', async () => {
        let res = await request('POST', '/api/guardian/action', {
            action: 'watch',
            channelId: 10,
            userId: 2,
            actionToken: 'guardian-action:alert-a:0'
        }, 'director', 2);
        assert.equal(res.status, 200);

        res = await request('POST', '/api/guardian/action', {
            action: 'watch',
            channelId: 10,
            userId: 2,
            actionToken: 'guardian-action:alert-a:0'
        }, 'director', 2);
        assert.equal(res.status, 200);
        assert.equal(res.data.duplicate, true);

        res = await request('POST', '/api/guardian/action', {
            action: 'watch',
            channelId: 10,
            userId: 2,
            actionToken: 'guardian-action:alert-b:0'
        }, 'director', 2);
        assert.equal(res.status, 200);

        assert.equal(state.guardianActions.filter(a => a.action_type === 'director_watch').length, 2);
    });

    it('keeps owner-only controls narrower than general Guardian admin controls', async () => {
        let res = await request('POST', '/api/guardian/toggle', { channelId: 10, guardianEnabled: false }, 'admin', 3);
        assert.equal(res.status, 403);

        res = await request('POST', '/api/guardian/toggle', { channelId: 10, guardianEnabled: false }, 'director', 2);
        assert.equal(res.status, 200);
        assert.equal(state.writes.some(w => w.type === 'toggle'), true);

        res = await request('POST', '/api/guardian/emergency-stop', { stop: true }, 'director', 2);
        assert.equal(res.status, 403);

        res = await request('POST', '/api/guardian/emergency-stop', { stop: true }, 'creator', 1);
        assert.equal(res.status, 200);
        assert.equal(state.emergencyStop, true);
    });

    it('filters active mutes for regular users and allows only self-unmute outside admin roles', async () => {
        let res = await request('GET', '/api/guardian/mutes/active', undefined, 'animator', 2);
        assert.equal(res.status, 200);
        assert.deepEqual(res.data.map(m => m.id), [2]);

        res = await request('DELETE', '/api/guardian/mutes/1', undefined, 'animator', 2);
        assert.equal(res.status, 403);
        assert.deepEqual(state.clearMuteCalls, []);

        res = await request('DELETE', '/api/guardian/mutes/2', undefined, 'animator', 2);
        assert.equal(res.status, 200);
        assert.deepEqual(state.clearMuteCalls, [{ channelId: 10, userId: 2 }]);

        res = await request('GET', '/api/guardian/mutes/active', undefined, 'admin', 3);
        assert.equal(res.status, 200);
        assert.deepEqual(res.data.map(m => m.id), [1, 2]);
    });

    it('passes user identity and exact admin flag into Guardian command handling', async () => {
        let res = await request('POST', '/api/guardian/command', { channelId: 44, command: '/g status' }, 'animator', 2);
        assert.equal(res.status, 200);
        assert.equal(state.commandCalls.at(-1).userId, 2);
        assert.equal(state.commandCalls.at(-1).commandText, '/g status');
        assert.equal(state.commandCalls.at(-1).isAdmin, false);

        res = await request('POST', '/api/guardian/command', { channelId: 44, command: '/g top' }, 'admin', 3);
        assert.equal(res.status, 200);
        assert.equal(state.commandCalls.at(-1).userId, 3);
        assert.equal(state.commandCalls.at(-1).isAdmin, true);
    });
});
