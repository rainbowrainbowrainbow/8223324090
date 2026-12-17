'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ChatOutbox = require('../js/chat-outbox');

function fakeStorage() {
    const data = new Map();
    return {
        getItem: (key) => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => data.set(key, String(value)),
        removeItem: (key) => data.delete(key),
        keys: () => Array.from(data.keys())
    };
}

// A persistent backend shared between two outbox instances stands in for a reload.
function sharedBackend() {
    const memory = ChatOutbox.memoryBackend();
    return memory;
}

describe('chat outbox', () => {
    it('restores unsent entries after a reload with their original key', async () => {
        const backend = sharedBackend();
        const storage = fakeStorage();
        const first = ChatOutbox.createOutbox({ backend, storage });
        await first.setUser(7);
        const saved = await first.add({ channelId: 3, kind: 'message', path: '/channels/3/messages', body: { content: 'привіт' } });

        const afterReload = ChatOutbox.createOutbox({ backend, storage });
        const restored = await afterReload.setUser('7');

        assert.equal(restored.length, 1);
        assert.equal(restored[0].clientMessageId, saved.clientMessageId);
        assert.equal(restored[0].body.content, 'привіт');
        assert.equal(ChatOutbox.readPendingCount(storage, 7), 1);
    });

    it('never shows one user\'s entries to another user', async () => {
        const backend = sharedBackend();
        const storage = fakeStorage();
        const outbox = ChatOutbox.createOutbox({ backend, storage });
        await outbox.setUser(7);
        await outbox.add({ channelId: 3, kind: 'message', body: { content: 'secret' } });

        const other = await outbox.setUser(8);

        assert.deepEqual(other, []);
        assert.equal(outbox.count(), 0);
        assert.equal(ChatOutbox.readPendingCount(storage, 8), 0);
        assert.equal(ChatOutbox.readPendingCount(storage, 7), 0);
    });

    it('keeps the key on updates and forgets confirmed entries', async () => {
        const storage = fakeStorage();
        const outbox = ChatOutbox.createOutbox({ storage });
        await outbox.setUser(7);
        const entry = await outbox.add({ channelId: 3, kind: 'message', body: { content: 'a' }, prefix: 'gif' });
        assert.match(entry.clientMessageId, /^gif-/);

        const updated = await outbox.update(entry.clientMessageId, { state: 'failed', attempts: 2, clientMessageId: 'other' });
        assert.equal(updated.clientMessageId, entry.clientMessageId);
        assert.equal(updated.attempts, 2);

        assert.equal(await outbox.remove(entry.clientMessageId), true);
        assert.equal(outbox.count(), 0);
        assert.equal(storage.getItem(ChatOutbox.PENDING_KEY), null);
    });

    it('clears everything on logout', async () => {
        const backend = sharedBackend();
        const storage = fakeStorage();
        const outbox = ChatOutbox.createOutbox({ backend, storage });
        await outbox.setUser(7);
        await outbox.add({ channelId: 3, kind: 'message', body: { content: 'a' } });
        await outbox.clear();

        const fresh = ChatOutbox.createOutbox({ backend, storage });
        assert.deepEqual(await fresh.setUser(7), []);
        assert.equal(storage.getItem(ChatOutbox.PENDING_KEY), null);
    });

    it('falls back to memory when the persistent store breaks', async () => {
        const broken = {
            kind: 'indexeddb',
            put: () => Promise.reject(new Error('quota')),
            remove: () => Promise.reject(new Error('quota')),
            all: () => Promise.reject(new Error('quota')),
            clear: () => Promise.reject(new Error('quota'))
        };
        const outbox = ChatOutbox.createOutbox({ backend: broken, storage: fakeStorage() });
        await outbox.setUser(7);
        const entry = await outbox.add({ channelId: 3, kind: 'voice', body: {} });

        assert.equal(outbox.backendKind(), 'memory');
        assert.equal(outbox.get(entry.clientMessageId).kind, 'voice');
    });

    it('drops the ownerless legacy queue', () => {
        const storage = fakeStorage();
        storage.setItem(ChatOutbox.LEGACY_QUEUE_KEY, JSON.stringify([{ channelId: 1, data: { content: 'x' } }]));

        assert.equal(ChatOutbox.dropLegacyQueue(storage), 1);
        assert.equal(storage.getItem(ChatOutbox.LEGACY_QUEUE_KEY), null);

        storage.setItem(ChatOutbox.LEGACY_QUEUE_KEY, '{broken');
        assert.equal(ChatOutbox.dropLegacyQueue(storage), 0);
        assert.equal(storage.getItem(ChatOutbox.LEGACY_QUEUE_KEY), null);
    });

    it('classifies failures for retry', () => {
        assert.equal(ChatOutbox.classifyFailure(null), 'retry');
        assert.equal(ChatOutbox.classifyFailure(Object.assign(new Error('x'), { status: 502 })), 'retry');
        assert.equal(ChatOutbox.classifyFailure(Object.assign(new Error('x'), { status: 429, code: 'rate_limited' })), 'retry');
        assert.equal(ChatOutbox.classifyFailure(new Error('network')), 'retry');
        assert.equal(ChatOutbox.classifyFailure(Object.assign(new Error('x'), { status: 403, code: 'chat_muted' })), 'blocked');
        assert.equal(ChatOutbox.classifyFailure(Object.assign(new Error('x'), { status: 400 })), 'rejected');
        assert.equal(ChatOutbox.classifyFailure(Object.assign(new Error('x'), { status: 403 })), 'rejected');
    });

    it('makes keys the server accepts', () => {
        for (let i = 0; i < 20; i += 1) {
            assert.match(ChatOutbox.newClientMessageId('voice'), /^voice-[A-Za-z0-9_.:-]+$/);
            assert.ok(ChatOutbox.newClientMessageId('voice').length <= 64);
        }
    });
});
