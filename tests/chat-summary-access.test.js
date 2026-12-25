'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const SECRET = 'chat-summary-access-secret';
const originalSecret = process.env.JWT_SECRET;
const MODULES = ['../db', '../middleware/auth', '../routes/summary', '../services/summary-agent', '../services/ai-config'];
const ROLES = { 1: 'creator', 2: 'director', 3: 'admin', 4: 'manager', 5: 'animator' };
// Channel 10 has everybody, channel 20 only the creator.
const MEMBERS = new Set(['10:1', '10:2', '10:3', '10:4', '10:5', '20:1']);

let server;
let baseUrl;
let aiCalls;
let messageQueries;

function clearModules() {
    for (const modulePath of MODULES) delete require.cache[require.resolve(modulePath)];
}

function mock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

async function query(sql, params = []) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    const answer = rows => ({ rows, rowCount: rows.length });
    // The list of the user's chats; checked first because the fixture answers only for one channel.
    if (/^SELECT c\.id FROM chat_channels c JOIN chat_channel_members member .*member\.user_id = \$1 /.test(text)) {
        return answer([10, 20].filter(id => MEMBERS.has(`${id}:${Number(params[0])}`)).map(id => ({ id })));
    }
    const access = parkChatFixtureQuery(text, params, {
        isMember: (channelId, userId) => MEMBERS.has(`${channelId}:${userId}`)
    });
    if (access) {
        // The shared fixture makes everyone a creator; give each user their own role.
        if (text.includes('FROM organization_memberships om')) {
            access.rows = access.rows.map(row => ({ ...row, role: ROLES[Number(params[0])] }));
        }
        return access;
    }
    if (/SELECT is_active, session_revoked_at,/i.test(text)) return answer([{ is_active: true, session_revoked_at: null }]);
    if (/SELECT id, username, role, extra_roles/i.test(text)) {
        const id = Number(params[0]);
        return answer([{
            id, username: `user-${id}`, name: `User ${id}`, role: ROLES[id], extra_roles: [], page_allowlist: [], page_denylist: [],
            action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'],
            default_business_context: 'event_genix', is_active: true
        }]);
    }
    if (/FROM chat_messages m JOIN users u/.test(text)) {
        messageQueries.push({ channelId: Number(params[0]), hours: params[1] });
        const at = new Date('2026-12-17T10:00:00Z');
        return answer([1, 2].map(id => ({ id, content: `text ${id}`, created_at: at, author: 'Author' })));
    }
    if (/^SELECT id, name FROM chat_channels WHERE archived_at IS NULL AND id = ANY/.test(text)) {
        return answer([10, 20].filter(id => params[0].map(Number).includes(id)).map(id => ({ id, name: `Channel ${id}` })));
    }
    if (/FROM chat_summaries s JOIN chat_channels/.test(text)) {
        return answer([10, 20].filter(id => params[1].map(Number).includes(id)).map(id => ({ id, channel_id: id, summary: 'saved' })));
    }
    return answer([]);
}

async function call(method, path, userId) {
    const token = jwt.sign({ id: userId, userId, username: `user-${userId}`, role: ROLES[userId] }, SECRET, { expiresIn: '1h' });
    const response = await fetch(`${baseUrl}/api/summary${path}`, { method, headers: { Authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json().catch(() => null) };
}

describe('chat summary access', () => {
    before(async () => {
        process.env.JWT_SECRET = SECRET;
        clearModules();
        mock('../db', { pool: { query } });
        mock('../services/ai-config', {
            callUnifiedChatCompletion: async (request) => {
                aiCalls.push(request);
                return { ok: true, text: 'summary', model: 'test', usage: {} };
            }
        });
        const app = express();
        app.use('/api/summary', require('../routes/summary'));
        await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });
    after(async () => {
        await new Promise(resolve => server.close(resolve));
        clearModules();
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    });
    beforeEach(() => { aiCalls = []; messageQueries = []; });

    it('refuses a request without a session', async () => {
        const response = await fetch(`${baseUrl}/api/summary/channel/10`, { method: 'POST' });
        assert.equal(response.status, 401);
        assert.equal(aiCalls.length, 0);
    });

    it('is available only to roles with the summary permission', async () => {
        for (const userId of [3, 4, 5]) {
            for (const [method, path] of [['POST', '/channel/10'], ['POST', '/all'], ['GET', '/history'], ['GET', '/usage']]) {
                assert.equal((await call(method, path, userId)).status, 403, `${ROLES[userId]} ${method} ${path}`);
            }
        }
        assert.equal(aiCalls.length, 0);
        for (const userId of [1, 2]) {
            const allowed = await call('POST', '/channel/10', userId);
            assert.equal(allowed.status, 200, ROLES[userId]);
            assert.equal(allowed.body.summary, 'summary');
        }
    });

    it('summarizes only chats the user is a member of', async () => {
        const refused = await call('POST', '/channel/20', 2);
        assert.equal(refused.status, 403);
        assert.deepEqual([aiCalls.length, messageQueries.length], [0, 0], 'nothing is read or paid for');
        assert.equal((await call('POST', '/channel/20', 1)).status, 200);
    });

    it('limits the overall summary and the history to the same chats', async () => {
        const all = await call('POST', '/all', 2);
        assert.equal(all.status, 200);
        assert.deepEqual(all.body.channels.map(channel => channel.channelId), [10]);
        assert.deepEqual((await call('GET', '/history', 2)).body.map(row => row.channel_id), [10]);
        assert.deepEqual((await call('GET', '/history', 1)).body.map(row => row.channel_id), [10, 20]);
    });

    it('keeps the period within a week', async () => {
        for (const [value, hours] of [['24', 24], ['99999', 168], ['-5', 24], ['abc', 24]]) {
            messageQueries = [];
            await call('POST', `/channel/10?hours=${value}`, 2);
            assert.deepEqual(messageQueries, [{ channelId: 10, hours }], value);
        }
    });
});
