'use strict';

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js/offline.js'), 'utf8');

it('the open page lets go of the old offline database, so the new service worker can delete it', async () => {
    const connections = [];
    const context = vm.createContext({
        console,
        setTimeout: () => 0,
        clearTimeout() {},
        setInterval: () => 0,
        localStorage: { getItem: () => null },
        navigator: { onLine: true },
        document: { addEventListener() {}, getElementById: () => null, readyState: 'complete' },
        window: { addEventListener() {} },
        indexedDB: {
            open() {
                const db = {
                    closed: false,
                    close() { db.closed = true; },
                    transaction() {
                        const countRequest = { result: 0 };
                        setImmediate(() => countRequest.onsuccess({ target: countRequest }));
                        const store = { count: () => countRequest, index: () => store, getAll: () => countRequest };
                        return { objectStore: () => store };
                    }
                };
                connections.push(db);
                const request = {};
                setImmediate(() => request.onsuccess({ target: { result: db } }));
                return request;
            }
        }
    });
    vm.runInContext(source + '\nglobalThis.queue = OfflineQueue;', context, { filename: 'js/offline.js' });

    await context.queue.getPendingCount();
    const first = connections.at(-1);
    assert.equal(typeof first.onversionchange, 'function');
    first.onversionchange();
    assert.equal(first.closed, true);

    const opened = connections.length;
    await context.queue.getPendingCount();
    assert.equal(connections.length, opened + 1, 'the next call opens a new connection');
});
