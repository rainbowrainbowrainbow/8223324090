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

    it('drops the quoted text of a deleted message, flagged by the server or deleted in the same list', async () => {
        const cache = ChatHistoryCache.createHistoryCache({ backend: ChatHistoryCache.memoryBackend(), limit: 2 });
        await cache.setUser(5);
        await cache.saveMessages(7, [
            { id: 1, seq: 1, content: 'секрет', deletedAt: '2026-12-17T10:00:00Z' },
            { id: 2, seq: 2, content: 'b', replyTo: 1, replyContent: 'секрет', replyUsername: 'ann' },
            { id: 3, seq: 3, content: 'c', replyTo: 90, replyContent: 'секрет', replyUsername: 'ann', replyDeleted: true }
        ]);
        const { messages } = await cache.loadMessages(7);
        assert.doesNotMatch(JSON.stringify(messages), /секрет|ann/);
        assert.deepEqual(messages.map((m) => m.replyDeleted), [true, true]);
        assert.deepEqual(messages.map((m) => m.content), ['b', 'c']);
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

describe('chat history cache: offline staff list', () => {
    const fs = require('node:fs');
    const path = require('node:path');

    it('keeps only id, display name and avatar: no phones, emails, roles or usernames', async () => {
        const cache = ChatHistoryCache.createHistoryCache({ backend: ChatHistoryCache.memoryBackend() });
        await cache.setUser(5);
        await cache.saveUsers([
            { id: 1, displayName: 'Анна', avatarUrl: '/uploads/a.png', username: 'anna', phone: '+380501112233', email: 'a@x.ua', role: 'manager' },
            { id: 2, displayName: 'Борис' },
            null,
            { displayName: 'no id' }
        ]);
        const saved = await cache.loadUsers();
        assert.deepEqual(saved.users, [
            { id: 1, displayName: 'Анна', avatarUrl: '/uploads/a.png' },
            { id: 2, displayName: 'Борис', avatarUrl: null }
        ]);
        const raw = JSON.stringify(saved);
        assert.doesNotMatch(raw, /380501112233|a@x\.ua|manager|anna/);
    });

    it('another user, or no user, never sees the staff list', async () => {
        const backend = ChatHistoryCache.memoryBackend();
        const first = ChatHistoryCache.createHistoryCache({ backend });
        await first.setUser(5);
        await first.saveUsers([{ id: 1, displayName: 'Анна' }]);
        const second = ChatHistoryCache.createHistoryCache({ backend });
        await second.setUser(6);
        assert.equal(await second.loadUsers(), null);
        const anonymous = ChatHistoryCache.createHistoryCache({});
        await anonymous.saveUsers([{ id: 1, displayName: 'Анна' }]);
        assert.equal(await anonymous.loadUsers(), null);
    });

    it('clear() erases the staff list (logout deletes the whole database)', async () => {
        const cache = ChatHistoryCache.createHistoryCache({ backend: ChatHistoryCache.memoryBackend() });
        await cache.setUser(5);
        await cache.saveUsers([{ id: 1, displayName: 'Анна' }]);
        await cache.clear();
        await cache.setUser(5);
        assert.equal(await cache.loadUsers(), null);
    });

    it('chat page saves the staff list with the history and restores it when offline', () => {
        const page = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'chat-page.js'), 'utf8');
        assert.match(page, /cache\.saveUsers\(_chatUsers\)/);
        assert.match(page, /cache\.loadUsers\(\)/);
        assert.match(page, /_chatUsers = savedUsers\.users/);
    });
});

it('keeps the saved history working after the phone closed the database in the background', async () => {
    const { fakeIndexedDb } = require('./helpers/fake-indexed-db');
    const idb = fakeIndexedDb();
    const backend = ChatHistoryCache.indexedDbBackend(idb);
    await backend.put('a', 1);
    idb.dropConnections();
    assert.equal(await backend.get('a'), 1);
    assert.equal(idb.connections.length, 2);
});
