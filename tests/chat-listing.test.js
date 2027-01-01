'use strict';

// The unread counter and the conversation list use one server rule, so the counter never
// shows a number for a chat that is not in the list; a pin belongs to one person.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let queries;
let chat;
const flat = (sql) => String(sql).replace(/\s+/g, ' ').trim();
const ROWS = [
    { id: 1, channel_id: 1, name: '#загальний', slug: 'zahalnyi', type: 'public', is_dm: false, unread_count: '2' },
    { id: 2, channel_id: 2, name: 'dm', slug: 'dm-5-9', type: 'private', is_dm: true, dm_user_ids: [5, 9], unread_count: '1', pinned_at: '2026-12-18T10:00:00Z' },
    { id: 3, channel_id: 3, name: 'Помічник', slug: 'assistant-dialog-5', type: 'assistant', linked_entity_type: 'assistant_dialog', is_dm: false, unread_count: '1' }
];

function clearModules() {
    ['../db', '../services/chatService'].forEach((name) => { delete require.cache[require.resolve(name)]; });
}

describe('chat listing rule', () => {
    before(() => {
        clearModules();
        const pool = {
            async query(sql, params = []) {
                const text = flat(sql);
                queries.push({ text, params });
                if (text.startsWith('UPDATE chat_channel_members SET pinned_at')) return { rows: [{ pinned_at: params[2] ? '2026-12-18T10:00:00Z' : null }] };
                if (text.startsWith('UPDATE chat_channels SET')) return { rows: [{ ...ROWS[0], avatar_url: params[0] }] };
                if (text.includes('AS unread_count')) return { rows: ROWS.map((row) => ({ ...row })) };
                return { rows: [] };
            }
        };
        const id = require.resolve('../db');
        require.cache[id] = { id, filename: id, loaded: true, exports: { pool, query: pool.query } };
        chat = require('../services/chatService');
    });
    after(clearModules);
    beforeEach(() => { queries = []; });

    it('counts exactly the chats the list shows', async () => {
        const listed = (await chat.getChannels(5)).filter((ch) => ch.listed);
        const unread = await chat.getUnreadCounts(5, null);
        assert.match(queries.find(q => q.text.startsWith('SELECT m.channel_id')).text, /COALESCE\(c.is_archived, false\) = false/);
        assert.deepEqual(listed.map((ch) => ch.id), [1, 2]);
        assert.deepEqual(Object.keys(unread.channels).map(Number), listed.map((ch) => ch.id));
        assert.equal(unread.total, listed.reduce((sum, ch) => sum + ch.unreadCount, 0));
    });

    it('sends the pin with each chat and sorts pinned chats first', async () => {
        const list = await chat.getChannels(5);
        assert.deepEqual(list.map((ch) => ch.pinned), [false, true, false]);
        assert.match(queries[0].text, /ORDER BY \(m\.pinned_at IS NULL\), last_message_at DESC NULLS LAST/);
    });

    it('pins for one person only', async () => {
        assert.equal(await chat.setChannelPinned(2, 5, true), true);
        assert.equal(await chat.setChannelPinned(2, 5, false), false);
        assert.match(queries[0].text, /WHERE channel_id = \$1 AND user_id = \$2/);
        assert.deepEqual(queries[0].params, [2, 5, true]);
    });

    it('updates only requested channel fields, returns a photo and never exposes a foreign URL', async () => {
        const url = 'data:image/webp;base64,YQ==';
        const photo = await chat.updateChannel(1, { avatarUrl: url });
        assert.deepEqual(queries[0].params, [url, 1]);
        assert.match(queries[0].text, /SET avatar_url = \$1, updated_at = NOW\(\) WHERE id = \$2/);
        assert.equal(photo.avatarUrl, url);
        assert.equal((await chat.updateChannel(1, { avatarUrl: 'https://example.invalid/' })).avatarUrl, null);
        assert.equal((await chat.updateChannel(1, { avatarUrl: null })).avatarUrl, null);
        await chat.updateChannel(1, { name: '#Test' });
        assert.ok(!queries.at(-1).text.includes('avatar_url'));
    });

    it('adds the pin column without touching existing rows', () => {
        const sql = fs.readFileSync(path.join(__dirname, '../db/migrations/488_chat_channel_member_pin.sql'), 'utf8').replace(/--.*$/gm, '');
        assert.match(flat(sql), /^ALTER TABLE chat_channel_members ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;$/);
    });
});

describe('what counts as the assistant dialog', () => {
    const { isListedChatChannel } = require('../services/chatListing');

    it('a group with «помічник» in its name is an ordinary chat', () => {
        assert.equal(isListedChatChannel({ name: 'Помічники аніматорів', slug: 'pomichnyky', type: 'general' }), true);
        assert.equal(isListedChatChannel({ name: 'Помічник кухні', slug: 'kuhnia', type: 'general' }), true);
    });

    it('the assistant dialog itself stays out of the list', () => {
        assert.equal(isListedChatChannel(ROWS[2]), false);
        assert.equal(isListedChatChannel({ name: 'Помічник', slug: 'old' }), false);
    });
});
