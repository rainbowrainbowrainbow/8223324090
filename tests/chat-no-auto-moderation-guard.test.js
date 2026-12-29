'use strict';

// Guard: no chat send path may judge the text of a message again. The owner removed the automatic
// swearing filter; only manual blocks (chat_mutes) and spam limits may stop a message.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const SEND_PATH_FILES = [
    'routes/chat.js', 'services/chatService.js', 'services/chatScheduledAccess.js', 'services/websocket.js',
    'services/chat-bot.js', 'services/linkPreview.js', 'services/bookingChatMembership.js', 'services/chatUploadStorage.js'
];
// Words the removed filter used to block by mistake, plus one it blocked on purpose.
const PHRASES = [
    'Сьогодні чисте небо', 'Це хибне твердження', 'Необхідно перевірити касу', 'Мені підходить', 'Зелена трава',
    'Закладка у книзі', 'Мій номер 0671234567', 'Привет, как дела', 'дурень'
];

function runtimeFiles(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
        const file = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : runtimeFiles(file);
        return entry.name.endsWith('.js') ? [file] : [];
    });
}

describe('chat send paths stay free of automatic text checks (source)', () => {
    const files = ['server.js', ...runtimeFiles('routes'), ...runtimeFiles('services'), ...runtimeFiles('middleware')];

    it('loads Guardian only from its own routes and the server scheduler', () => {
        const users = files.filter(file => /require\(\s*['"][./a-z]*\/guardian['"]\s*\)/.test(read(file))
            && !(file === 'server.js' && !/services\/guardian['"]/.test(read(file))));
        assert.deepEqual(users.sort(), ['routes/guardian.js', 'server.js']);
        const serverImports = [...read('server.js').matchAll(/const \{([^}]+)\} = require\('\.\/services\/guardian'\)/g)]
            .map(match => match[1].trim());
        assert.deepEqual(serverImports.sort(), ['ensureGuardianMemberships', 'runDailyReports']);
    });

    it('writes manual blocks only from the Guardian tools', () => {
        const writers = files.filter(file => /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+chat_mutes\b/i.test(read(file)));
        assert.deepEqual(writers.sort(), ['routes/guardian.js', 'services/guardian.js', 'services/guardianIdempotency.js']);
    });

    it('has no text-judging vocabulary in the send path files', () => {
        for (const file of SEND_PATH_FILES) {
            assert.doesNotMatch(read(file), /toxic|profan|censor|swear|obscen|нецензурн|preCheckMessage|auto_?mute/i, file);
        }
    });
});

const SECRET = 'chat-no-auto-moderation-secret';
const CHAT_MODULES = ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/websocket',
    '../services/chat-bot', '../services/guardian', '../services/ai-config', '../services/linkPreview', '../services/gamification'];
const originalJwtSecret = process.env.JWT_SECRET;
const realNow = Date.now;
const PDF = require('./helpers/upload-pdf');
const CHANNEL = 5;
const TARGET_CHANNEL = 6;
const USER = 1;

describe('chat send paths deliver any text as written (routes over the real chat service)', () => {
    let server;
    let baseUrl;
    let skew = 0;
    let state;
    const originals = new Map();

    function installMock(modulePath, exports) {
        const id = require.resolve(modulePath);
        require.cache[id] = { id, filename: id, loaded: true, exports };
    }

    // Any method call on the module counts as an automatic check and tries to block the message.
    function spy(name) {
        return new Proxy({}, {
            get: (_target, method) => async () => {
                state.checks.push(`${name}.${String(method)}`);
                return { blocked: true, message: 'blocked by an automatic check' };
            }
        });
    }

    function addMessage(fields) {
        const row = { id: state.messages.length + 1, channel_id: CHANNEL, user_id: USER, seq: 1, username: 'user-1',
            display_name: 'User 1', content_type: 'text', metadata: {}, created_at: new Date(), ...fields };
        if (typeof row.metadata === 'string') row.metadata = JSON.parse(row.metadata);
        state.messages.push(row);
        return row;
    }

    async function query(sql, params = []) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        const answer = rows => ({ rows, rowCount: rows.length });
        const access = parkChatFixtureQuery(text, params, { isMember: () => true });
        if (access) return access;
        if (/^(INSERT|UPDATE|DELETE).*\b(chat_mutes|guardian_\w+)/i.test(text)) state.moderationWrites.push(text);
        if (/SELECT is_active, session_revoked_at,/i.test(text)) return answer([{ is_active: true, session_revoked_at: null }]);
        if (/SELECT id, username, role, extra_roles/i.test(text)) {
            return answer([{ id: USER, username: 'user-1', name: 'User 1', role: 'creator', extra_roles: [], page_allowlist: [],
                page_denylist: [], action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'],
                default_business_context: 'event_genix', is_active: true }]);
        }
        if (/^SELECT next_chat_seq/i.test(text)) return answer([{ seq: state.messages.length + 1 }]);
        if (/FROM chat_upload_blobs/i.test(text) && state.sourceBlob) return answer([state.sourceBlob]);
        const insert = /^INSERT INTO chat_messages \(([^)]+)\) VALUES \(([^)]+)\)/i.exec(text.replace('next_chat_seq($1)', '1'));
        if (insert) {
            const values = insert[2].split(',').map(value => value.trim());
            return answer([addMessage(Object.fromEntries(insert[1].split(',').map((column, index) => {
                const param = /^\$(\d+)/.exec(values[index]);
                return [column.trim(), param ? params[param[1] - 1] : values[index].replace(/'/g, '')];
            })))]);
        }
        if (/^INSERT INTO chat_polls/i.test(text)) return answer([{ id: 1, question: params[2] }]);
        if (/^WITH edited AS \( UPDATE chat_messages SET content = \$1/i.test(text)) {
            const row = state.messages.find(message => message.id === Number(params[1]));
            row.content = params[0];
            return answer([{ ...row, unmentioned_user_ids: [] }]);
        }
        if (/FROM chat_messages\b/i.test(text) && params.length === 1) {
            return answer(state.messages.filter(message => message.id === Number(params[0])));
        }
        return answer([]);
    }

    async function call(method, pathname, body) {
        const form = body instanceof FormData;
        const token = jwt.sign({ id: USER, userId: USER, username: 'user-1', name: 'User 1', role: 'creator' }, SECRET, { expiresIn: '1h' });
        const res = await fetch(`${baseUrl}/api/chat${pathname}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, ...(form ? {} : { 'Content-Type': 'application/json' }) },
            body: form ? body : JSON.stringify(body)
        });
        const data = await res.json();
        return { status: res.status, data };
    }

    before(async () => {
        for (const modulePath of CHAT_MODULES) {
            const id = require.resolve(modulePath);
            originals.set(id, require.cache[id]);
            delete require.cache[id];
        }
        process.env.JWT_SECRET = SECRET;
        const pool = { query, connect: async () => ({ query, release() {} }) };
        installMock('../db', { pool, query });
        installMock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args), sendToUser: () => {}, getOnlineUserIds: () => [], getLastSeen: () => null
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', spy('guardian'));
        installMock('../services/ai-config', spy('ai'));
        installMock('../services/linkPreview', { fetchPreview: async () => null, processMessageLinks: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });
        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(() => {
        state = { checks: [], moderationWrites: [], messages: [], broadcasts: [], sourceBlob: null };
    });

    after(async () => {
        Date.now = realNow;
        if (server) await new Promise(resolve => server.close(resolve));
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        for (const [id, cached] of originals) {
            if (cached) require.cache[id] = cached;
            else delete require.cache[id];
        }
    });

    function upload(caption) {
        const form = new FormData();
        form.append('file', new Blob([PDF], { type: 'application/pdf' }), 'plan.pdf');
        form.append('caption', caption);
        return form;
    }

    const paths = {
        'text message': phrase => call('POST', `/channels/${CHANNEL}/messages`, { content: phrase, clientMessageId: `text-${skew}` }),
        'file caption': phrase => call('POST', `/channels/${CHANNEL}/upload`, upload(phrase)),
        'forwarded file': phrase => {
            const source = addMessage({ content: phrase, metadata: { file: { name: 'plan.pdf', storageKey: 'channels/5/plan.pdf' } } });
            state.sourceBlob = { message_id: source.id, channel_id: CHANNEL, original_name: 'plan.pdf', content_type: 'application/pdf',
                file_size: PDF.length, storage_key: 'channels/5/plan.pdf', data: PDF };
            return call('POST', `/messages/${source.id}/forward`, { channelId: TARGET_CHANNEL });
        },
        'edited message': (phrase) => {
            const message = addMessage({ content: 'before the edit' });
            return call('PUT', `/messages/${message.id}`, { content: phrase });
        },
        'thread reply': (phrase) => {
            const root = addMessage({ content: 'root' });
            return call('POST', `/messages/${root.id}/thread`, { content: phrase });
        },
        'disappearing message': phrase => call('POST', `/channels/${CHANNEL}/ephemeral`, { content: phrase, expiresInMinutes: 5 }),
        'scheduled message': phrase => call('POST', `/channels/${CHANNEL}/schedule`, {
            content: phrase, scheduledAt: new Date(realNow() + 3600000).toISOString()
        }),
        'poll question': phrase => call('POST', `/channels/${CHANNEL}/poll`, { question: phrase, options: ['так', 'ні'] })
    };

    for (const [name, send] of Object.entries(paths)) {
        it(`stores every phrase unchanged: ${name}`, async () => {
            for (const phrase of PHRASES) {
                // The spam limit stays on: keep the sends apart instead of switching it off.
                skew += 1100;
                Date.now = () => realNow() + skew;
                const res = await send(phrase);
                assert.ok(res.status === 200 || res.status === 201, `${phrase}: ${res.status} ${JSON.stringify(res.data)}`);
                assert.equal(res.data.code, undefined, phrase);
                assert.equal(state.messages.at(-1).content, phrase);
            }
            await new Promise(resolve => setImmediate(resolve));
            assert.deepEqual(state.checks, []);
            assert.deepEqual(state.moderationWrites, []);
            assert.deepEqual(state.broadcasts.filter(([, type]) => /mute|block|appeal|moderat/i.test(type)), []);
        });
    }
});
