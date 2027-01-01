'use strict';

// AC-19 (access audit 2026-12-11): channel membership and settings need
// chat.channels.manage or channel ownership. Plain membership only allows
// leaving the channel. The guardian moderation bot is no longer invited.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');

const TEST_JWT_SECRET = 'chat-channel-manage-authz-secret';
const originalJwtSecret = process.env.JWT_SECRET;

let server;
let baseUrl;
let state;

const CHANNELS = {
    1: { id: 1, slug: 'general', name: '#general', is_default: true, created_by: null },
    2: { id: 2, slug: 'team', name: '#team', is_default: false, created_by: 20 },
    3: { id: 3, slug: 'dm-20-21', name: 'DM', is_dm: true, type: 'dm', dm_user_ids: [20, 21], created_by: 20 }
};

const PARTICIPANTS = {
    20: { username: 'owner-user', role: 'animator' },
    21: { username: 'member-user', role: 'animator' },
    22: { username: 'outsider-user', role: 'animator' },
    30: { username: 'admin-user', role: 'admin' },
    31: { username: 'director-user', role: 'director' },
    32: { username: 'creator-user', role: 'creator' },
    40: { username: 'guardian', role: 'animator' }
};

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/websocket',
        '../services/chat-bot', '../services/guardian', '../services/linkPreview', '../services/gamification']
        .forEach(modulePath => {
            try { delete require.cache[require.resolve(modulePath)]; } catch {}
        });
}

function membershipRow(userId) {
    return {
        organization_id: 1, business_id: 2, context_key: 'event_genix', business_status: 'active',
        organization_status: 'active', access_mode: 'membership', role: PARTICIPANTS[userId]?.role || 'animator',
        extra_roles: [], page_allowlist: [], page_denylist: [], action_allowlist: [], action_denylist: [],
        business_modules: ['chat', 'timeline', 'tasks', 'warehouse'], is_default: true
    };
}

function isMember(channelId, userId) {
    return state.memberships.has(`${channelId}:${userId}`);
}

function fakePool() {
    return {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            let rows = null;
            if (text.startsWith('INSERT INTO admin_audit_log')) {
                state.audit.push([...params.slice(0, 4), JSON.parse(params[4])]);
                return { rows: [], rowCount: 1 };
            }
            if (text.includes('FROM users u JOIN business_memberships bm')) {
                // Recipient roster for loadParkWorkParticipants.
                const ids = params[1] || Object.keys(PARTICIPANTS).map(Number);
                rows = ids.filter(id => PARTICIPANTS[id]).map(id => ({
                    user_id: id, username: PARTICIPANTS[id].username, platform_role: PARTICIPANTS[id].role,
                    staff_ids: [], ...membershipRow(id)
                }));
            } else if (text.includes('FROM organization_memberships om')) rows = [membershipRow(state.actorId)];
            else if (text.includes('FROM businesses b JOIN organizations')) rows = [membershipRow(state.actorId)];
            else if (text.startsWith('SELECT c.id FROM chat_channels c')) {
                rows = Object.values(CHANNELS).filter(c => isMember(c.id, Number(params[0]))).map(c => ({ id: c.id }));
            } else if (text.includes('FROM chat_channels c JOIN chat_channel_members member')) {
                const channelId = Number(params[0]);
                rows = isMember(channelId, Number(params[1])) && CHANNELS[channelId] ? [CHANNELS[channelId]] : [];
            } else if (/SELECT id FROM users WHERE username = \$1/i.test(text)) {
                const id = Object.keys(PARTICIPANTS).find(key => PARTICIPANTS[key].username === params[0]);
                rows = id ? [{ id: Number(id) }] : [];
            } else if (/UPDATE chat_messages SET is_important = \$1 WHERE id = \$2/i.test(text)) {
                state.calls.push(['important', params[1], params[0]]);
                rows = [{ channel_id: 2 }];
            } else if (/UPDATE employee_profiles SET last_activity_at|UPDATE users SET last_seen_at/i.test(text)) {
                rows = [];
            }
            if (!rows && text.startsWith('SELECT user_id FROM chat_channel_members WHERE channel_id = $1')) rows = [];
            if (!rows) throw new Error(`Unexpected chat channel manage test query: ${text}`);
            return { rows, rowCount: rows.length };
        },
        connect: async () => { throw new Error('Unexpected transaction'); }
    };
}

function fakeChatService() {
    return {
        isMember: async (channelId, userId) => isMember(channelId, userId),
        getChannelById: async channelId => CHANNELS[channelId] || null,
        ensureDefaultMemberships: async () => {},
        getChannels: async userId => Object.values(CHANNELS)
            .filter(channel => isMember(channel.id, userId))
            .map(channel => ({ id: channel.id, name: channel.name, isDm: channel.is_dm === true, type: channel.type || null,
                createdBy: channel.created_by })),
        addMember: async (...args) => state.calls.push(['addMember', ...args]),
        removeMember: async (...args) => state.calls.push(['removeMember', ...args]),
        getMessageById: async messageId => (messageId === 500 ? { id: 500, channel_id: 2, user_id: 20 } : null),
        deleteMessage: async (messageId, userId, canModerate) => {
            state.calls.push(['deleteMessage', messageId, userId, canModerate]);
            return canModerate === true || userId === 20 ? { id: messageId, channel_id: 2 } : null;
        },
        createChannel: async (slug, name, description, userId) => { state.calls.push(['createChannel', slug, userId]); return { id: 99, slug, name }; },
        archiveChannel: async channelId => state.calls.push(['archiveChannel', channelId]),
        updateChannel: async (channelId, changes) => { state.calls.push(['updateChannel', channelId]); return { id: channelId, ...changes }; },
        updateActivityStats: async () => {},
        mapMessageRow: row => row
    };
}

async function request(actorId, method, path, body) {
    state.actorId = actorId;
    const role = PARTICIPANTS[actorId].role;
    const token = jwt.sign({ id: actorId, userId: actorId, username: PARTICIPANTS[actorId].username, role },
        TEST_JWT_SECRET, { expiresIn: '1h' });
    const headers = { Authorization: `Bearer ${token}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

describe('AC-19 chat channel management authorization', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        clearModules();
        const pool = fakePool();
        installMock('../db', { pool, query: pool.query.bind(pool) });
        installMock('../services/chatService', fakeChatService());
        installMock('../services/websocket', {
            broadcastToChannel: () => {}, sendToUser: () => {}, getOnlineUserIds: () => [], getLastSeen: () => null
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', { preCheckMessage: async () => ({ blocked: false }) });
        installMock('../services/linkPreview', { fetchPreview: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });
        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`;
                resolve();
            });
        });
    });

    beforeEach(() => {
        state = {
            actorId: null,
            calls: [], audit: [],
            memberships: new Set(['1:20', '1:21', '1:30', '1:31', '1:32', '2:20', '2:21', '2:30', '2:31', '2:32', '3:20', '3:21'])
        };
    });

    after(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    it('only management creates an ordinary channel; the channel owner is not enough', async () => {
        for (const actorId of [20, 21, 22]) {
            const denied = await request(actorId, 'POST', '/api/chat/channels', { name: 'Новий' });
            assert.equal(denied.status, 403, `actor ${actorId}`);
            assert.equal(denied.data.error, 'channel_manage_required');
        }
        assert.deepEqual(state.calls, []);
        for (const actorId of [30, 31, 32]) {
            state.calls = [];
            const created = await request(actorId, 'POST', '/api/chat/channels', { name: 'Новий' });
            assert.equal(created.status, 201, `actor ${actorId}`);
            assert.deepEqual(state.calls, [['createChannel', 'новий', actorId]]);
        }
    });

    it('a plain member cannot add or remove other people', async () => {
        const add = await request(21, 'POST', '/api/chat/channels/2/members', { userId: 22 });
        const addByName = await request(21, 'POST', '/api/chat/channels/2/members', { username: 'outsider-user' });
        const remove = await request(21, 'DELETE', '/api/chat/channels/2/members/20');
        const removeDefault = await request(21, 'DELETE', '/api/chat/channels/1/members/30');
        for (const res of [add, addByName, remove, removeDefault]) {
            assert.equal(res.status, 403);
            assert.equal(res.data.error, 'channel_manage_required');
        }
        assert.deepEqual(state.calls, []);
    });

    it('a plain member cannot rename, archive or delete the channel', async () => {
        const rename = await request(21, 'PATCH', '/api/chat/channels/2', { name: '#x' });
        const archive = await request(21, 'PATCH', '/api/chat/channels/2', { isArchived: true });
        assert.equal((await request(21, 'PATCH', '/api/chat/channels/2', { taskOutcomesEnabled: true })).status, 403);
        const del = await request(21, 'DELETE', '/api/chat/channels/2');
        for (const res of [rename, archive, del]) assert.equal(res.status, 403);
        assert.deepEqual(state.calls, []);
    });

    it('normalizes a creator photo, lets an admin remove it and audits fields without content', async () => {
        const sharp = require('sharp');
        const file = await sharp({ create: { width: 180, height: 100, channels: 3, background: 'red' } })
            .withMetadata().png().toBuffer();
        const payload = { name: '#Example', description: 'Confidential text', avatarUrl: 'data:image/png;base64,' + file.toString('base64') };
        const result = await request(20, 'PATCH', '/api/chat/channels/2', payload);
        assert.equal(result.status, 200);
        assert.match(result.data.avatarUrl, /^data:image\/webp;base64,/);
        const meta = await sharp(Buffer.from(result.data.avatarUrl.split(',')[1], 'base64')).metadata();
        assert.deepEqual([meta.width, meta.height, meta.format, meta.exif], [128, 128, 'webp', undefined]);
        assert.deepEqual(state.audit, [['chat_channel_update', 'chat', 'owner-user', '2',
            { fields: ['name', 'description', 'avatarUrl'] }]]);
        const removed = await request(30, 'PATCH', '/api/chat/channels/2', { avatarUrl: null });
        assert.equal(removed.data.avatarUrl, null);
        assert.equal(state.audit[1][4].photoRemoved, true);
        assert.equal(state.audit[1][2], 'admin-user');
        const unchanged = await request(20, 'PATCH', '/api/chat/channels/2', { description: 'New' });
        assert.ok(!Object.hasOwn(unchanged.data, 'avatarUrl'));
    });

    it('refuses invalid images, an outsider, member or DM without writing or fetching URLs', async () => {
        const patch = (actor, avatarUrl, id = 2) => request(actor, 'PATCH', '/api/chat/channels/' + id, { avatarUrl });
        for (const bad of [false, '', 'https://example.invalid/x', 'data:image/svg+xml;base64,PHN2Zy8+',
            'data:image/png;base64,YQ==', 'data:image/png;base64,' + 'A'.repeat(65536)]) {
            assert.equal((await patch(20, bad)).status, 400);
        }
        assert.equal((await patch(21, null)).status, 403);
        assert.equal((await patch(22, null)).status, 403);
        assert.equal((await patch(20, null, 3)).status, 403);
        assert.deepEqual(state.calls, []);
        assert.deepEqual(state.audit, []);
    });

    it('a member may always leave a channel', async () => {
        const res = await request(21, 'DELETE', '/api/chat/channels/2/members/21');
        assert.equal(res.status, 200);
        assert.deepEqual(state.calls, [['removeMember', 2, 21]]);
    });

    it('a member may leave a DM but nobody can change DM membership', async () => {
        assert.equal((await request(21, 'DELETE', '/api/chat/channels/3/members/21')).status, 200);
        assert.equal((await request(20, 'DELETE', '/api/chat/channels/3/members/21')).status, 403);
        assert.equal((await request(20, 'POST', '/api/chat/channels/3/members', { userId: 22 })).status, 403);
    });

    it('the guardian moderation bot is no longer invited: automatic moderation is off', async () => {
        const res = await request(21, 'POST', '/api/chat/channels/2/members', { username: 'guardian' });
        assert.equal(res.status, 409);
        assert.equal(res.data.code, 'guardian_disabled');
        assert.deepEqual(state.calls, []);
    });

    it('an existing reserved slug cannot be activated or receive invitees, even by its creator', async () => {
        const previous = CHANNELS[2].slug;
        CHANNELS[2].slug = 'task-outcomes-test';
        try {
            assert.equal((await request(20, 'POST', '/api/chat/channels/2/members', { userId: 22 })).status, 403);
            assert.equal((await request(20, 'PATCH', '/api/chat/channels/2', { taskOutcomesEnabled: true })).status, 403);
            assert.deepEqual(state.calls, []);
            assert.equal((await request(20, 'PATCH', '/api/chat/channels/2', { taskOutcomesEnabled: false })).status, 200);
            assert.deepEqual(state.calls, [['updateChannel', 2]]);
        } finally {
            CHANNELS[2].slug = previous;
        }
    });

    it('the channel creator manages their own channel without the registry right', async () => {
        assert.equal((await request(20, 'POST', '/api/chat/channels/2/members', { userId: 22 })).status, 200);
        assert.equal((await request(20, 'DELETE', '/api/chat/channels/2/members/21')).status, 200);
        assert.equal((await request(20, 'PATCH', '/api/chat/channels/2', { taskOutcomesEnabled: 'false' })).status, 400);
        assert.equal((await request(20, 'PATCH', '/api/chat/channels/2', { name: '#renamed' })).status, 200);
        assert.deepEqual(state.calls, [['addMember', 2, 22], ['removeMember', 2, 21], ['updateChannel', 2]]);
        // ...but not someone else's channel.
        assert.equal((await request(20, 'POST', '/api/chat/channels/1/members', { userId: 22 })).status, 403);
    });

    it('creator, director and admin manage any channel they belong to through chat.channels.manage', async () => {
        for (const actorId of [30, 31, 32]) {
            state.calls = [];
            assert.equal((await request(actorId, 'POST', '/api/chat/channels/2/members', { userId: 22 })).status, 200, `actor ${actorId}`);
            assert.equal((await request(actorId, 'DELETE', '/api/chat/channels/1/members/21')).status, 200, `actor ${actorId}`);
            assert.equal((await request(actorId, 'DELETE', '/api/chat/channels/2')).status, 200, `actor ${actorId}`);
            assert.deepEqual(state.calls, [['addMember', 2, 22], ['removeMember', 1, 21], ['archiveChannel', 2]]);
        }
    });

    it('AC-20: only chat.messages.moderate holders delete others\' messages and mark them important', async () => {
        const member = await request(21, 'DELETE', '/api/chat/messages/500');
        assert.equal(member.status, 403);
        assert.deepEqual(state.calls, [['deleteMessage', 500, 21, false]]);
        assert.equal((await request(21, 'PATCH', '/api/chat/messages/500/important', { important: true })).status, 403);
        for (const actorId of [30, 31, 32]) {
            state.calls = [];
            assert.equal((await request(actorId, 'DELETE', '/api/chat/messages/500')).status, 200, `actor ${actorId}`);
            assert.equal((await request(actorId, 'PATCH', '/api/chat/messages/500/important', { important: true })).status, 200, `actor ${actorId}`);
            assert.deepEqual(state.calls, [['deleteMessage', 500, actorId, true], ['important', 500, true]]);
        }
        state.calls = [];
        assert.equal((await request(20, 'DELETE', '/api/chat/messages/500')).status, 200, 'author deletes own message');
        assert.deepEqual(state.calls, [['deleteMessage', 500, 20, false]]);
    });

    it('the channel list tells the UI which channels the user manages', async () => {
        const member = await request(21, 'GET', '/api/chat/channels');
        assert.equal(member.status, 200);
        assert.deepEqual(member.data.map(c => [c.id, c.canManage]), [[1, false], [2, false], [3, false]]);
        const owner = await request(20, 'GET', '/api/chat/channels');
        assert.deepEqual(owner.data.map(c => [c.id, c.canManage]), [[1, false], [2, true], [3, false]]);
        const admin = await request(30, 'GET', '/api/chat/channels');
        assert.deepEqual(admin.data.map(c => [c.id, c.canManage]), [[1, true], [2, true]]);
    });
});
