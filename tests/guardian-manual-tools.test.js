'use strict';

// Manual Guardian tools over the real service: they must survive the removal of the automatic filter.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const MOCKED = ['../db', '../services/websocket', '../services/ai-config', '../services/guardianDmProvisioning',
    '../services/guardianDelivery', '../services/guardian'];
const ADMIN_ONLY = '🔒 Ця команда доступна тільки адміністраторам.';

describe('manual Guardian tools', () => {
    const originals = new Map();
    let guardian;
    let state;

    async function query(sql, params = []) {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        state.queries.push({ text, params });
        const answer = rows => ({ rows, rowCount: rows.length });
        if (text === 'SELECT id FROM users WHERE username = $1') return answer(params[0] === 'olena' ? [{ id: 7 }] : []);
        if (text.startsWith('INSERT INTO guardian_trust_scores')) return answer([{ score: 60 }]);
        if (text.startsWith('SELECT trust_score AS score')) return answer([{ score: 60 }]);
        if (/^SELECT name, slug FROM chat_channels/.test(text)) return answer([{ name: 'Команда', slug: 'team' }]);
        if (/FROM guardian_actions/.test(text) && /GROUP BY action_type/.test(text)) return answer(state.actions);
        if (/FROM guardian_mood_tracking/.test(text)) {
            return answer(/COUNT\(\*\)/.test(text)
                ? [{ total_messages: '0', avg_sentiment: null, positive_count: '0', negative_count: '0', neutral_count: '0' }] : []);
        }
        if (/FROM chat_messages/.test(text)) return answer(state.messages);
        return answer([]);
    }
    const ran = pattern => state.queries.filter(entry => pattern.test(entry.text));
    const command = (text, isAdmin = true) => guardian.handleGuardianCommand(5, 1, 'boss', text, isAdmin);

    before(() => {
        for (const modulePath of MOCKED) {
            const id = require.resolve(modulePath);
            originals.set(id, require.cache[id]);
            delete require.cache[id];
        }
        const install = (modulePath, exports) => {
            const id = require.resolve(modulePath);
            require.cache[id] = { id, filename: id, loaded: true, exports };
        };
        install('../db', { pool: { query, connect: async () => ({ query, release() {} }) }, query });
        install('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args), sendToUser: () => {}, broadcast: () => {}
        });
        install('../services/ai-config', {
            callUnifiedChatCompletion: async () => { throw new Error('AI is off in this test'); },
            hasAnySharedAIKey: () => false,
            getAvailableProviders: () => []
        });
        install('../services/guardianDmProvisioning', { provisionGuardianDirectorDm: async () => null });
        install('../services/guardianDelivery', { guardianRecipientQuery: () => ({ text: 'SELECT 1', values: [] }) });
        // The service starts its timers on load; they must not keep the test process alive.
        const realSetInterval = global.setInterval;
        global.setInterval = (...args) => realSetInterval(...args).unref();
        try { guardian = require('../services/guardian'); } finally { global.setInterval = realSetInterval; }
    });
    beforeEach(() => { state = { queries: [], broadcasts: [], actions: [], messages: [] }; });
    after(() => {
        for (const [id, cached] of originals) {
            if (cached) require.cache[id] = cached;
            else delete require.cache[id];
        }
    });

    it('/g mute stores a manual block for the asked time and tells the channel', async () => {
        const started = Date.now();
        const res = await command('/g mute @olena 10');
        assert.match(res.response, /@olena замʼючено на 10 хв/);
        const [insert] = ran(/^INSERT INTO chat_mutes/);
        assert.deepEqual(insert.params.slice(0, 2), [5, 7]);
        const minutes = (insert.params[3].getTime() - started) / 60000;
        assert.ok(minutes >= 10 && minutes < 10.5, String(minutes));
        assert.equal(state.broadcasts[0][1], 'chat:user-muted');
        assert.equal(state.broadcasts[0][2].userId, 7);
    });

    it('/g unmute ends the block and tells the channel', async () => {
        const res = await command('/g unmute @olena');
        assert.match(res.response, /розмʼючено/);
        assert.deepEqual(ran(/^UPDATE chat_mutes SET muted_until = NOW\(\)/)[0].params, [5, 7]);
        assert.equal(state.broadcasts[0][1], 'chat:user-unmuted');
    });

    it('/g trust changes the trust level and keeps the history', async () => {
        const res = await command('/g trust @olena + допомогла новачку');
        assert.match(res.response, /Довіра @olena: 60 \(\+10\)/);
        assert.equal(ran(/^INSERT INTO guardian_trust_scores/).length, 1);
        assert.deepEqual(ran(/^INSERT INTO guardian_trust_history/)[0].params, [7, 10, 'допомогла новачку']);
    });

    it('refuses manual tools to people without the Guardian right', async () => {
        for (const text of ['/g mute @olena 10', '/g unmute @olena', '/g trust @olena +']) {
            assert.equal((await command(text, false)).response, ADMIN_ONLY, text);
        }
        assert.equal(ran(/chat_mutes|guardian_trust/).length, 0);
    });

    it('drops the word-list commands from the command set and the help', async () => {
        for (const text of ['/g rules', '/g learn слово']) {
            assert.match((await command(text)).response, /Невідома команда/, text);
        }
        assert.equal(ran(/guardian_toxic_words|guardian_whitelist/).length, 0);
        const help = (await command('/g help')).response;
        assert.doesNotMatch(help, /\/g (rules|learn)/);
        assert.match(help, /\/g mute/);
    });

    it('builds and saves a daily report with no data from the old filter', async () => {
        state.messages = [{ id: 1, username: 'olena', content: 'Добрий день', created_at: new Date() }];
        const summary = await guardian.generateDailyReport(5, '2026-12-17');
        assert.match(summary, /Повідомлень: 1\nБлокувань: 0\nЗамасковано: 0/);
        assert.deepEqual(ran(/^INSERT INTO guardian_reports/)[0].params.slice(4), [0, 0]);
    });

    it('counts manual blocks in the daily report', async () => {
        state.messages = [{ id: 1, username: 'olena', content: 'Добрий день', created_at: new Date() }];
        state.actions = [{ action_type: 'mute', cnt: '2' }];
        assert.match(await guardian.generateDailyReport(5, '2026-12-17'), /Блокувань: 2/);
    });

    it('answers zeros when nothing fills the mood table any more', async () => {
        assert.deepEqual(await guardian.getChannelMoodSummary(5, 'week'), {
            totalMessages: 0, avgSentiment: 0, positiveCount: 0, negativeCount: 0, neutralCount: 0, topEmotions: [], period: 'week'
        });
    });
});
