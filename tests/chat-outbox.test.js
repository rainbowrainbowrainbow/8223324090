'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ChatOutbox = require('../js/chat-outbox');
const { fakeIndexedDb } = require('./helpers/fake-indexed-db');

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
    it('keeps saving to the device after the phone closed the database in the background', async () => {
        const idb = fakeIndexedDb();
        const before = ChatOutbox.createOutbox({ backend: ChatOutbox.indexedDbBackend(idb) });
        await before.setUser(7);
        await before.add({ clientMessageId: 'one', channelId: 3 });
        idb.dropConnections();
        await before.add({ clientMessageId: 'two', channelId: 3 });
        assert.equal(before.backendKind(), 'indexeddb');

        const reloaded = ChatOutbox.createOutbox({ backend: ChatOutbox.indexedDbBackend(idb) });
        const entries = await reloaded.setUser(7);
        assert.deepEqual(entries.map((entry) => entry.clientMessageId).sort(), ['one', 'two']);
    });

    it('gives up after one new connection, so a broken database cannot block sending', async () => {
        const idb = fakeIndexedDb();
        idb.bornDead = true;
        const outbox = ChatOutbox.createOutbox({ backend: ChatOutbox.indexedDbBackend(idb) });
        await outbox.setUser(7);
        await outbox.add({ clientMessageId: 'one', channelId: 3 });
        assert.equal(outbox.backendKind(), 'memory');
        assert.equal(outbox.list().length, 1);
        assert.equal(idb.connections.length, 2);
    });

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

// multer, which receives the upload on the server, reads it with busboy.
function readWithBusboy(form) {
    return new Promise((resolve, reject) => {
        const parser = require('busboy')({ headers: { 'content-type': form.contentType }, defParamCharset: 'utf8' });
        const read = { fields: {}, file: null };
        parser.on('field', (name, value) => { read.fields[name] = value; });
        parser.on('file', (name, stream) => {
            const chunks = [];
            stream.on('data', (chunk) => chunks.push(chunk)).on('end', () => { read.file = Buffer.concat(chunks); });
        });
        parser.on('error', reject).on('close', () => resolve(read));
        parser.end(Buffer.from(form.body));
    });
}

describe('chat upload body', () => {
    it('is the form a server reads: fields first, Cyrillic name, exact bytes', async () => {
        const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 256);
        const form = ChatOutbox.multipartBody(
            { clientMessageId: 'file-1', caption: 'два\nрядки' },
            { name: 'Фото "зал"\r\n.jpg', type: 'image/jpeg', bytes: bytes.buffer }
        );
        assert.ok(form.body instanceof Uint8Array);
        const busboy = await readWithBusboy(form);
        assert.deepEqual(busboy.fields, { clientMessageId: 'file-1', caption: 'два\r\nрядки' });
        assert.deepEqual(new Uint8Array(busboy.file), bytes);
        const read = await new Response(form.body, { headers: { 'Content-Type': form.contentType } }).formData();
        assert.deepEqual([...read.keys()], ['clientMessageId', 'caption', 'file']);
        assert.equal(read.get('clientMessageId'), 'file-1');
        assert.equal(read.get('caption'), 'два\r\nрядки');
        assert.equal(read.get('file').type, 'image/jpeg');
        assert.match(read.get('file').name, /^Фото ("|%22)зал/);
        assert.deepEqual(new Uint8Array(await read.get('file').arrayBuffer()), bytes);
    });
});
