'use strict';

// Package 3, items 18 and 19: pure server rules of channel notes and the channel archive.
// Real SQL and real access run in tests/integration/chat-notes-archive.test.js.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const notes = require('../services/channelNotes');
const archive = require('../services/chatChannelArchive');

describe('note text', () => {
    it('is accepted up to the limit and refused above it instead of being cut', () => {
        assert.deepEqual(notes.normalizeNoteText('  ' + 'я'.repeat(4000) + '\n'), { text: 'я'.repeat(4000) });
        assert.deepEqual(notes.normalizeNoteText('я'.repeat(4001)), { error: 'Нотатка задовга: максимум 4000 символів.', code: 'note_too_long' });
        for (const empty of ['', '   ', '\u0000', null, 5, {}]) assert.equal(notes.normalizeNoteText(empty).code, 'note_text_required');
    });
});

describe('note audience', () => {
    const row = { id: 1, text: 'a', user_id: 5, is_shared: true, channel_id: 9 };
    it('labels private, channel and board notes apart', () => {
        assert.equal(notes.shapeNote(row, 5).visibility, 'channel');
        assert.equal(notes.shapeNote({ ...row, is_shared: false }, 5).visibility, 'private');
        assert.equal(notes.shapeNote({ ...row, channel_id: null }, 5).visibility, 'board');
        assert.equal(notes.shapeNote(row, 5).isOwn, true);
        assert.equal(notes.shapeNote(row, 6).isOwn, false);
    });
    it('only a shared note with a channel has a channel audience', () => {
        assert.equal(notes.isChannelNote(row), true);
        assert.equal(notes.isChannelNote({ ...row, is_shared: false }), false);
        assert.equal(notes.isChannelNote({ ...row, channel_id: null }), false);
    });
    it('a signed-out request has no note channels and no database query', async () => {
        const db = { query: async () => { throw new Error('must not be asked'); } };
        assert.deepEqual(await notes.loadNoteChannelIds(db, {}), []);
        assert.equal(await notes.canUseNoteChannel(db, {}, 9), false);
        assert.equal(await notes.loadOwnNote(db, { user: { id: 5 } }, 'abc'), null);
    });
    it('the live event carries no note text', () => {
        const id = require.resolve('../services/websocket');
        const before = require.cache[id];
        const sent = [];
        require.cache[id] = { id, filename: id, loaded: true, exports: { broadcastToChannel: (...args) => { sent.push(args); } } };
        try { notes.emitChannelNoteEvent('9', '1', 'updated'); } finally {
            if (before) require.cache[id] = before; else delete require.cache[id];
        }
        assert.deepEqual(sent, [[9, 'chat:note', { channelId: 9, noteId: 1, action: 'updated' }]]);
    });
});

describe('channel restore', () => {
    it('refuses a broken or unknown id', async () => {
        const db = { query: async () => ({ rows: [] }) };
        assert.equal((await archive.restoreChannel(db, { id: 5 }, 'x', () => true)).status, 400);
        assert.equal((await archive.restoreChannel(db, { id: 5 }, 7, () => true)).status, 404);
    });
    it('a person who cannot read the channel gets 404 before the manage right is asked', async () => {
        const db = { query: async sql => ({ rows: /SELECT \* FROM chat_channels/.test(sql) ? [{ id: 7, is_archived: true }] : [] }) };
        const result = await archive.restoreChannel(db, { id: 5, role: 'creator' }, 7, () => { throw new Error('asked too early'); });
        assert.equal(result.status, 404);
    });
});
