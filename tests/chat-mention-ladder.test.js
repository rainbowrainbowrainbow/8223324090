'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { settingsCache } = require('../services/cache');
const {
    DEFAULT_MENTION_LADDER, MENTION_LADDER_SETTING_KEY, buildMentionTelegramText,
    checkChatMentionLadder, loadMentionLadder, normalizeMentionLadder, saveMentionLadder
} = require('../services/chatMentionLadder');

const MENTION = {
    user_id: 2, channel_id: 5, sender_id: 1, sender_name: 'Олена', id: 5, name: 'Кухня', is_dm: false,
    linked_entity_type: null, telegram_chat_id: '777', content: 'Секретний текст', content_type: 'text', metadata: { urgentMention: true }, expires_at: null
};

// The SQL itself runs against PostgreSQL in tests/integration/chat-mention-ladder.integration.test.js.
function setup({ setting = null, due = {}, unread = [MENTION], people = [2], canRead = true, sendPush } = {}) {
    const claims = [];
    const told = [];
    const pool = {
        async query(sql, params) {
            if (/SELECT value FROM settings/.test(sql)) return { rows: setting ? [{ value: JSON.stringify(setting) }] : [] };
            if (/FOR UPDATE SKIP LOCKED/.test(sql)) {
                claims.push(params);
                return { rows: due[params[0]] || [] };
            }
            if (/FROM chat_mentions mention/.test(sql)) return { rows: unread };
            throw new Error(`Unexpected query: ${sql}`);
        }
    };
    const run = () => checkChatMentionLadder({
        pool,
        sendPush: sendPush || (async ({ userId, repeat }) => told.push(`push to ${userId}${repeat ? ' again' : ''}`)),
        sendTelegram: async (chatId, text) => told.push(`telegram to ${chatId}: ${text.split('\n')[0]}`),
        loadRecipients: async (ids) => new Map(ids.filter((id) => people.includes(id)).map((id) => [id, { id }])),
        canReadChannel: async () => canRead
    });
    return { run, claims, told };
}

describe('mention ladder', () => {
    beforeEach(() => settingsCache.invalidate(MENTION_LADDER_SETTING_KEY));

    it('repeats the push first and writes to Telegram at the next step', async () => {
        const first = setup({ due: { 0: [{ id: 10, stale: false }] } });
        await first.run();
        assert.deepEqual(first.told, ['push to 2 again']);
        assert.deepEqual(first.claims, [[1, 10, true], [0, 5, true]]);

        const second = setup({ due: { 1: [{ id: 10, stale: false }] } });
        await second.run();
        assert.deepEqual(second.told, ['telegram to 777: Терміново: тебе згадали в Кухня']);
    });

    it('uses the intervals from the settings and passes a switched-off step silently', async () => {
        const ladder = setup({
            setting: { repeatMinutes: 0, telegramMinutes: 30 }, due: { 0: [{ id: 10, stale: false }] }
        });
        await ladder.run();
        assert.deepEqual(ladder.claims, [[1, 30, true], [0, 0, false]]);
        assert.deepEqual(ladder.told, []);
    });

    for (const [name, options] of Object.entries({
        'the message was read or deleted': { unread: [] },
        'the step is a day late': { due: { 0: [{ id: 10, stale: true }] } },
        'the person no longer works here': { people: [] },
        'the person may no longer read the chat': { canRead: false }
    })) {
        it(`says nothing when ${name}`, async () => {
            const ladder = setup({ due: { 0: [{ id: 10, stale: false }], 1: [{ id: 11, stale: false }] }, ...options });
            await ladder.run();
            assert.deepEqual(ladder.told, []);
        });
    }

    it('tells the next person when one send fails', async () => {
        const told = [];
        const ladder = setup({
            due: { 0: [{ id: 10, stale: false }, { id: 11, stale: false }] },
            unread: [MENTION, { ...MENTION, user_id: 3 }], people: [2, 3],
            sendPush: async ({ userId }) => {
                if (userId === 2) throw new Error('push service is down');
                told.push(userId);
            }
        });
        await ladder.run();
        assert.deepEqual(told, [3]);
    });

    it('writes who and where to Telegram, without a client name or message text', () => {
        const origin = 'https://example.test';
        assert.equal(buildMentionTelegramText({ channel: MENTION, senderName: 'Олена', origin }),
            'Терміново: тебе згадали в Кухня\nОлена чекає: повідомлення ще не прочитано.\nhttps://example.test/chat.html?channelId=5');
        const linked = buildMentionTelegramText({
            channel: { ...MENTION, name: 'Свято Марії', linked_entity_type: 'booking' }, senderName: 'Олена', origin: null
        });
        assert.equal(linked, 'Терміново: тебе згадали в робочому чаті\nОлена чекає: повідомлення ще не прочитано.');
    });
});

describe('mention ladder intervals', () => {
    beforeEach(() => settingsCache.invalidate(MENTION_LADDER_SETTING_KEY));

    it('accepts whole minutes from 0 to 240 only', () => {
        assert.deepEqual(normalizeMentionLadder({ repeatMinutes: 0, telegramMinutes: 240 }), { repeatMinutes: 0, telegramMinutes: 240 });
        for (const bad of [null, {}, { repeatMinutes: 5 }, { repeatMinutes: '5', telegramMinutes: 5 },
            { repeatMinutes: -1, telegramMinutes: 5 }, { repeatMinutes: 5, telegramMinutes: 241 }, { repeatMinutes: 1.5, telegramMinutes: 5 }]) {
            assert.equal(normalizeMentionLadder(bad), null, JSON.stringify(bad));
        }
    });

    it('falls back to the defaults and returns what was saved', async () => {
        let value = 'broken';
        const db = {
            async query(sql, params) {
                if (/INSERT INTO settings/.test(sql)) value = params[1];
                return { rows: [{ value }] };
            }
        };
        assert.deepEqual(await loadMentionLadder(db), { ...DEFAULT_MENTION_LADDER });
        await saveMentionLadder(db, { repeatMinutes: 3, telegramMinutes: 15 });
        assert.deepEqual(await loadMentionLadder(db), { repeatMinutes: 3, telegramMinutes: 15 });
        await assert.rejects(saveMentionLadder(db, { repeatMinutes: 999, telegramMinutes: 15 }), { statusCode: 400 });
    });
});
