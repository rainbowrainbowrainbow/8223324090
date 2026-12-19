'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const MOCKED = ['../db', '../services/websocket', '../services/bookingVisibility', '../services/chat-bot', '../services/linkPreview'];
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
            queries: [], broadcasts: [], personal: [], bot: [], scopes: [], botFails: false, linkPreview: null,
            booking: { id: 'BK-2026-0042', date: '2026-12-20', time: '12:30:00', program_name: 'Квест', label: 'A', status: 'confirmed' }
        };
        mock('../db', {
            pool: {
                query: async (sql, params) => {
                    state.queries.push([sql.replace(/\s+/g, ' ').trim(), params]);
                    return { rows: /FROM bookings/.test(sql) && state.booking ? [state.booking] : [] };
                }
            }
        });
        mock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args),
            sendToUser: (...args) => state.personal.push(args)
        });
        mock('../services/bookingVisibility', {
            getVisibleBookingScope: actor => { state.scopes.push(actor); return { sql: 'AND b.visible' }; }
        });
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

    it('notifies the mentioned people and shows the booking the author may see', async () => {
        await run({ message: messageOf('@petro глянь bk-2026-0042'), mentionedUserIds: [8, 9] });

        assert.deepEqual(state.personal.map(args => [args[0], args[1], args[2].mentionedBy]),
            [['8', 'chat:mention', 'anna'], ['9', 'chat:mention', 'anna']]);
        assert.deepEqual(state.scopes, [ACTOR]);
        assert.match(state.queries[0][0], /AND b\.visible$/);
        assert.deepEqual(state.queries[0][1], ['BK-2026-0042']);
        assert.match(state.queries[1][0], /metadata = COALESCE\(metadata, '\{\}'::jsonb\) \|\| \$1::jsonb/);
        assert.deepEqual(state.broadcasts.map(args => [args[1], args[2].messageId, args[2].bookingPreview.time]),
            [['chat:booking-preview', 5, '12:30']]);
        assert.deepEqual(state.bot, [5]);
    });

    it('shows no booking card when the booking is hidden or the author is unknown', async () => {
        state.booking = null;
        await run({ message: messageOf('BK-2026-0042') });
        await run({ message: messageOf('BK-2026-0042'), actor: undefined });

        assert.equal(state.queries.length, 1, 'without an author the booking is not even read');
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
