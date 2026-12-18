'use strict';

// Service contract for reliable chat receive: unread counts skip deleted, scheduled
// and own messages; the catch-up query only looks for edits with a valid cursor.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    ['../db', '../services/chatService'].forEach((modulePath) => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

let queries;
let chat;

function flat(sql) {
    return String(sql).replace(/\s+/g, ' ').trim();
}

describe('chat reliable receive service', () => {
    before(() => {
        clearModules();
        const pool = {
            query: async (sql, params = []) => {
                const text = flat(sql);
                queries.push({ text, params });
                if (text.startsWith('SELECT LOCALTIMESTAMP::text AS cursor')) {
                    return { rows: [{ cursor: '2026-12-17 10:00:00.123456' }] };
                }
                // The edit lookup also has "cm.seq > $2 - N", so match it first.
                if (text.includes('cm.seq <= $2')) {
                    return { rows: [{ id: 9, channel_id: 10, seq: 1, user_id: 2, content: 'secret', deleted_at: '2026-12-17T10:00:00Z' }] };
                }
                if (text.includes('cm.seq > $2')) {
                    return { rows: [1, 2, 3].map((seq) => ({ id: seq, channel_id: 10, seq, user_id: 2, content: 'm' + seq, created_at: '2026-12-17T10:00:00Z' })) };
                }
                return { rows: [] };
            }
        };
        installMock('../db', { pool, query: pool.query.bind(pool) });
        chat = require('../services/chatService');
    });

    after(() => clearModules());

    beforeEach(() => { queries = []; });

    it('counts unread messages without deleted, scheduled or own ones', async () => {
        await chat.getUnreadCounts(5, null);
        const sql = queries[0].text;
        assert.match(sql, /ur\.deleted_at IS NULL/);
        assert.match(sql, /ur\.is_scheduled IS DISTINCT FROM TRUE/);
        assert.match(sql, /ur\.user_id <> \$1/);
    });

    it('accepts only database timestamps as a cursor', () => {
        assert.equal(chat.parseChangesCursor('2026-12-17 10:00:00.123456'), '2026-12-17 10:00:00.123456');
        assert.equal(chat.parseChangesCursor('2026-12-17T10:00:00'), '2026-12-17T10:00:00');
        assert.equal(chat.parseChangesCursor("2026-12-17'; DROP TABLE x;--"), null);
        assert.equal(chat.parseChangesCursor(''), null);
        assert.equal(chat.parseChangesCursor(undefined), null);
    });

    it('skips the edit lookup without a valid cursor and reports more pages', async () => {
        const result = await chat.getChannelChanges(10, { afterSeq: 0, since: 'garbage', limit: 2 });
        assert.equal(result.cursor, '2026-12-17 10:00:00.123456');
        assert.deepEqual(result.messages.map((m) => m.seq), [1, 2]);
        assert.equal(result.hasMore, true);
        assert.deepEqual(result.changed, []);
        assert.equal(queries.some((q) => q.text.includes('cm.seq <= $2')), false);
    });

    it('returns deleted messages from the edit lookup without their content', async () => {
        const result = await chat.getChannelChanges(10, { afterSeq: 5, since: '2026-12-17 09:00:00' });
        const lookup = queries.find((q) => q.text.includes('cm.seq <= $2'));
        assert.ok(lookup, 'the edit lookup runs with a valid cursor');
        assert.deepEqual(lookup.params, [10, 5, '2026-12-17 09:00:00']);
        assert.deepEqual(result.changed, [{ id: 9, channelId: 10, seq: 1, userId: 2, deletedAt: '2026-12-17T10:00:00Z' }]);
    });

    it('gives an empty preview for a conversation with no messages left', async () => {
        const preview = await chat.getChannelPreview(10);
        assert.equal(preview.lastMessageContent, null);
        assert.equal(preview.lastMessageAt, null);
        assert.match(queries[0].text, /cm\.deleted_at IS NULL/);
    });
});
