'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const MOCKED = ['../db', '../services/websocket', '../services/chatCards/records', '../services/chat-bot', '../services/linkPreview'];
const EFFECTS = '../services/chatMessageEffects';
const ACTOR = { id: 7, role: 'manager' };
let original;
let state;

function mock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function run(event) {
    return require(EFFECTS).runChatMessageEffects({ channelId: 10, actor: ACTOR, ...event });
}

const messageOf = content => ({ id: 5, channelId: 10, username: 'anna', content });

describe('what follows a stored chat message', () => {
    beforeEach(() => {
        original = new Map([...MOCKED, EFFECTS].map(path => [require.resolve(path), require.cache[require.resolve(path)]]));
        delete require.cache[require.resolve(EFFECTS)];
        state = {
            attached: [], broadcasts: [], personal: [], bot: [], botFails: false, linkPreview: null
        };
        mock('../db', { pool: {} });
        mock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args),
            sendToUser: (...args) => state.personal.push(args)
        });
        mock('../services/chatCards/records', { attachBooking: async (_db, wanted) => { state.attached.push(wanted); return true; } });
        mock('../services/chat-bot', {
            processMessage: async message => {
                state.bot.push(message.id);
                if (state.botFails) throw new Error('bot is down');
            }
        });
        mock('../services/linkPreview', { processMessageLinks: async () => state.linkPreview });
    });

    afterEach(() => {
        for (const [id, cached] of original) {
            if (cached) require.cache[id] = cached; else delete require.cache[id];
        }
    });

    it('notifies the mentioned people and asks for the card of the booking in the text', async () => {
        await run({ message: messageOf('@petro глянь bk-2026-0042'), mentionedUserIds: [8, 9] });

        assert.deepEqual(state.personal.map(args => [args[0], args[1], args[2].mentionedBy]),
            [['8', 'chat:mention', 'anna'], ['9', 'chat:mention', 'anna']]);
        assert.deepEqual(state.attached, [{ messageId: 5, channelId: 10, bookingId: 'BK-2026-0042', actor: ACTOR }]);
        assert.deepEqual(state.bot, [5]);
    });

    it('makes no booking card without a number, without the author or on a shared card', async () => {
        await run({ message: messageOf('без номера') });
        await run({ message: messageOf('BK-2026-0042'), actor: undefined });
        await run({ message: { ...messageOf('BK-2026-0042'), metadata: { recordCard: { kind: 'booking' } } } });

        assert.deepEqual(state.attached, []);
        assert.deepEqual(state.broadcasts, []);
    });

    it('keeps the other steps when one of them fails', async () => {
        state.botFails = true;
        state.linkPreview = { title: 'Сайт' };
        await run({ message: messageOf('https://example.com'), mentionedUserIds: [8] });

        assert.equal(state.personal.length, 1);
        assert.deepEqual(state.broadcasts, [[10, 'chat:link-preview',
            { channelId: 10, messageId: 5, linkPreview: { title: 'Сайт' } }]]);
    });
});
