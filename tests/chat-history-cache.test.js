const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ChatHistoryCache = require('../js/chat-history-cache');

describe('chat history cache', () => {
    it('keeps the newest messages per channel and drops deleted content', async () => {
        const cache = ChatHistoryCache.createHistoryCache({ backend: ChatHistoryCache.memoryBackend(), limit: 2 });
        await cache.setUser(5);
        await cache.saveMessages(7, [
            { id: 3, seq: 3, content: 'c' },
            { id: 1, seq: 1, content: 'a' },
            { id: 2, seq: 2, content: 'b', deletedAt: '2026-12-17T10:00:00Z', metadata: { url: 'x' } }
        ]);
        const saved = await cache.loadMessages(7);
        assert.deepEqual(saved.messages.map((m) => m.id), [2, 3]);
        assert.equal(saved.messages[0].content, '');
        assert.equal(saved.messages[0].metadata, null);
    });

    it('another user on the same device starts from an empty cache', async () => {
        const backend = ChatHistoryCache.memoryBackend();
        const first = ChatHistoryCache.createHistoryCache({ backend });
        await first.setUser(5);
        await first.saveChannels([{ id: 1, name: 'Мій канал' }]);
        assert.equal((await first.loadChannels()).channels.length, 1);

        const second = ChatHistoryCache.createHistoryCache({ backend });
        await second.setUser(6);
        assert.equal(await second.loadChannels(), null);
        await first.setUser(5);
        assert.equal(await first.loadChannels(), null, 'the previous user\'s data was wiped');
    });

    it('does nothing without a user', async () => {
        const cache = ChatHistoryCache.createHistoryCache({});
        await cache.saveChannels([{ id: 1 }]);
        assert.equal(await cache.loadChannels(), null);
    });

    it('has no IndexedDB backend where IndexedDB is missing', () => {
        assert.equal(ChatHistoryCache.indexedDbBackend(null), typeof indexedDB === 'undefined' ? null : ChatHistoryCache.indexedDbBackend(null));
    });
});
