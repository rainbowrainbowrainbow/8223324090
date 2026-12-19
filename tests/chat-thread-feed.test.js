const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { loadChat, message, channel } = require('./helpers/chat-page-harness');

describe('replies in a thread stay in the thread', () => {
    it('keeps them out of the opened feed, older pages and the catch-up, and counts them', async () => {
        const chat = loadChat();
        await chat.ready;
        const ch = channel(1);
        await chat.open(ch, [message(10, 10, { threadReplyCount: 1 }), message(11, 11, { threadRootId: 10, replyTo: 10 }), message(12, 12)]);
        assert.ok(chat.bubble(10) && chat.bubble(12));
        assert.equal(chat.bubble(11), null);
        assert.match(chat.bubble(10).querySelector('.chat-thread-badge').textContent, /^1 відповідь/);

        chat.route('GET', /\/changes\?/, {
            messages: [message(13, 13, { threadRootId: 10 }), message(14, 14)], changed: [],
            threads: [{ rootId: 10, count: 5 }], cursor: 'c', hasMore: false
        });
        await chat.receive.catchUp();
        await chat.flush();
        assert.equal(chat.bubble(13), null);
        assert.ok(chat.bubble(14));
        assert.match(chat.bubble(10).querySelector('.chat-thread-badge').textContent, /^5 відповідей/);
    });

    it('takes the counter from the server, so a repeated event does not count twice', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(1), [message(10, 10, { threadReplyCount: 1 })]);
        const event = { channelId: 1, rootMessageId: 10, threadReplyCount: 2, message: message(11, 11, { channelId: 1, threadRootId: 10 }) };
        chat.receive.handleChatEvent({ eventType: 'chat:thread-reply', payload: event });
        chat.receive.handleChatEvent({ eventType: 'chat:thread-reply', payload: event });
        assert.match(chat.bubble(10).querySelector('.chat-thread-badge').textContent, /^2 відповіді/);
    });

    it('opens the thread from a pinned reply', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(1), [message(10, 10, { threadReplyCount: 1 })]);
        const reply = message(11, 11, { threadRootId: 10, content: 'у треді' });
        chat.route('GET', /\/messages\/10\/thread$/, [reply]);
        const body = chat.doc.getElementById('chatInfoPanelBody');
        body.innerHTML = chat.feed.pinnedListHtml([reply]);
        body.querySelector('[data-pinned-jump]').click();
        await chat.flush();
        assert.match(chat.doc.getElementById('chatThreadMessages').textContent, /у треді/);
        assert.equal(chat.notices.length, 0);
    });
});

describe('thread replies on the server', () => {
    const queries = [];
    let service;
    const clear = () => ['../db', '../services/chatService'].forEach((m) => { delete require.cache[require.resolve(m)]; });
    before(() => {
        clear();
        const id = require.resolve('../db');
        const pool = {
            query: async (sql, params) => {
                const text = String(sql).replace(/\s+/g, ' ').trim();
                queries.push({ text, params });
                if (text.startsWith('SELECT LOCALTIMESTAMP')) return { rows: [{ cursor: 'c' }] };
                if (text.includes('cm.seq > $2')) return { rows: [{ id: 5, seq: 5, channel_id: 1, content: 'a', thread_root_id: 3 }, { id: 6, seq: 6, channel_id: 1, content: 'b', thread_root_id: 3 }] };
                if (text.startsWith('SELECT id, thread_reply_count')) return { rows: [{ id: 3, thread_reply_count: 7 }] };
                return { rows: [] };
            }
        };
        require.cache[id] = { id, filename: id, loaded: true, exports: { pool, query: pool.query } };
        service = require('../services/chatService');
    });
    after(clear);

    it('leaves them out of a feed page but not out of the full history', async () => {
        await service.getChannelMessages(1, 2, { feedOnly: true });
        await service.getChannelMessages(1, 2, {});
        const pages = queries.filter((q) => q.text.includes('ORDER BY cm.seq DESC'));
        assert.match(pages[0].text, /cm\.thread_root_id IS NULL/);
        assert.doesNotMatch(pages[1].text, /cm\.thread_root_id IS NULL/);
    });

    it('sends the new counter of every thread touched since', async () => {
        const result = await service.getChannelChanges(1, { afterSeq: 4 });
        assert.deepEqual(result.threads, [{ rootId: 3, count: 7 }]);
        assert.equal(result.messages.length, 2);
    });
});
