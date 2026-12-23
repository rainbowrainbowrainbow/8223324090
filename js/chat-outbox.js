/**
 * Chat outbox: messages and attachments the user has sent but the server has not
 * confirmed yet. Each entry is saved before the composer is cleared, so a failed
 * request, a closed tab or a reload never loses the text, file or voice note.
 *
 * - Entries belong to one user id; another user on the same browser never sees
 *   or sends them. Logout wipes the store (js/auth.js clearPrivateClientCaches).
 * - Each entry keeps its clientMessageId for life, so every retry is the same
 *   message to the server (one row per channel, sender and key).
 * - Storage is IndexedDB ('eg-chat-outbox'); when it is unavailable the outbox
 *   keeps entries in memory for the life of the page.
 * - A small localStorage record ('eg_chat_outbox_pending') holds the current
 *   user's count, so logout can warn "Є N невідправлених" synchronously.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatOutbox = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var DB_NAME = 'eg-chat-outbox';
    var STORE = 'items';
    var PENDING_KEY = 'eg_chat_outbox_pending';
    var LEGACY_QUEUE_KEY = 'pzp_chat_queue';
    var KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

    function newClientMessageId(prefix) {
        var head = String(prefix || 'msg').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'msg';
        var cryptoApi = typeof crypto !== 'undefined' ? crypto : null;
        var tail = cryptoApi && typeof cryptoApi.randomUUID === 'function'
            ? cryptoApi.randomUUID()
            : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
        return (head + '-' + tail).slice(0, 64);
    }

    // retry: the message may or may not have arrived; resend with the same key.
    // blocked: the server refused this sender for now (manual chat block); keep it.
    // rejected: the server will never accept this request as it is.
    function classifyFailure(err) {
        if (!err) return 'retry';
        var status = Number(err.status || 0);
        if (err.code === 'chat_muted') return 'blocked';
        if (!status || status >= 500 || status === 408 || status === 429 || err.code === 'rate_limited') return 'retry';
        return 'rejected';
    }

    function readBytes(blob) {
        if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(reader.result); };
            reader.onerror = function () { reject(reader.error); };
            reader.readAsArrayBuffer(blob);
        });
    }

    // The same form a browser builds from FormData, but as plain bytes. iPhone sent the
    // FormData of a picked photo with an empty body, while plain bodies always arrived.
    function multipartBody(fields, file) {
        var boundary = '----EventGenixChat' + Math.random().toString(36).slice(2) + Date.now().toString(36);
        var encoder = new TextEncoder();
        function quoted(value) {
            return String(value).replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/"/g, '%22');
        }
        var head = Object.keys(fields || {}).map(function (name) {
            return '--' + boundary + '\r\nContent-Disposition: form-data; name="' + quoted(name) + '"\r\n\r\n' +
                String(fields[name]).replace(/\r\n|\r|\n/g, '\r\n') + '\r\n';
        }).join('') +
            '--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + quoted(file.name) + '"\r\n' +
            'Content-Type: ' + (String(file.type || '').replace(/[\r\n]/g, '') || 'application/octet-stream') + '\r\n\r\n';
        var before = encoder.encode(head);
        var bytes = new Uint8Array(file.bytes);
        var after = encoder.encode('\r\n--' + boundary + '--\r\n');
        var body = new Uint8Array(before.length + bytes.length + after.length);
        body.set(before, 0);
        body.set(bytes, before.length);
        body.set(after, before.length + bytes.length);
        return { body: body, contentType: 'multipart/form-data; boundary=' + boundary };
    }

    function memoryBackend() {
        var items = new Map();
        return {
            kind: 'memory',
            put: function (entry) { items.set(entry.key, entry); return Promise.resolve(); },
            remove: function (key) { items.delete(key); return Promise.resolve(); },
            all: function () { return Promise.resolve(Array.from(items.values())); },
            clear: function () { items.clear(); return Promise.resolve(); }
        };
    }

    function requestPromise(request) {
        return new Promise(function (resolve, reject) {
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error); };
        });
    }

    function indexedDbBackend(factory, name) {
        var idb = factory || (typeof indexedDB !== 'undefined' ? indexedDB : null);
        if (!idb) return null;
        var dbName = name || DB_NAME;
        var opened = null;
        function open() {
            if (!opened) {
                opened = new Promise(function (resolve, reject) {
                    var request = idb.open(dbName, 1);
                    request.onupgradeneeded = function () {
                        var db = request.result;
                        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
                    };
                    request.onsuccess = function () {
                        var db = request.result;
                        // Logout deletes the database from another tab: let it go.
                        db.onversionchange = function () { db.close(); opened = null; };
                        db.onclose = function () { opened = null; };
                        resolve(db);
                    };
                    request.onerror = function () { opened = null; reject(request.error); };
                    request.onblocked = function () { opened = null; reject(new Error('chat outbox blocked')); };
                });
            }
            return opened;
        }
        // A phone may close the database while the app is in the background; the old
        // connection then throws InvalidStateError forever, so open a new one once.
        function run(mode, work) {
            return runOnce(mode, work).catch(function (err) {
                if (!err || err.name !== 'InvalidStateError') throw err;
                opened = null;
                return runOnce(mode, work);
            });
        }
        function runOnce(mode, work) {
            return open().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction(STORE, mode);
                    var result;
                    tx.oncomplete = function () { resolve(result); };
                    tx.onerror = function () { reject(tx.error); };
                    tx.onabort = function () { reject(tx.error || new Error('chat outbox aborted')); };
                    requestPromise(work(tx.objectStore(STORE))).then(function (value) { result = value; }, function () {});
                });
            });
        }
        return {
            kind: 'indexeddb',
            put: function (entry) { return run('readwrite', function (store) { return store.put(entry); }); },
            remove: function (key) { return run('readwrite', function (store) { return store.delete(key); }); },
            all: function () { return run('readonly', function (store) { return store.getAll(); }).then(function (rows) { return rows || []; }); },
            clear: function () { return run('readwrite', function (store) { return store.clear(); }); }
        };
    }

    // The old localStorage queue had no owner, so after a logout it was sent with
    // the next user's token. Nobody can tell whose it is: drop it.
    function dropLegacyQueue(storage) {
        if (!storage) return 0;
        try {
            var raw = storage.getItem(LEGACY_QUEUE_KEY);
            storage.removeItem(LEGACY_QUEUE_KEY);
            var parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed.length : 0;
        } catch (_) {
            try { storage.removeItem(LEGACY_QUEUE_KEY); } catch (__) {}
            return 0;
        }
    }

    function readPendingCount(storage, userId) {
        if (!storage) return 0;
        try {
            var record = JSON.parse(storage.getItem(PENDING_KEY) || 'null');
            if (!record || !record.count) return 0;
            if (userId != null && String(record.userId) !== String(userId)) return 0;
            return Number(record.count) || 0;
        } catch (_) {
            return 0;
        }
    }

    function createOutbox(options) {
        var opts = options || {};
        var storage = opts.storage || null;
        var primary = opts.backend || memoryBackend();
        var fallback = memoryBackend();
        var backend = primary;
        var userId = null;
        var cache = new Map(); // key -> entry for the bound user

        function keyFor(clientMessageId) { return String(userId) + ':' + clientMessageId; }

        function writeCount() {
            if (!storage) return;
            try {
                if (userId == null || cache.size === 0) storage.removeItem(PENDING_KEY);
                else storage.setItem(PENDING_KEY, JSON.stringify({ userId: String(userId), count: cache.size }));
            } catch (_) {}
        }

        // A broken IndexedDB (private mode, quota) must not block sending.
        function withFallback(action) {
            return Promise.resolve().then(function () { return action(backend); }).catch(function (err) {
                if (backend === fallback) throw err;
                backend = fallback;
                return Promise.all(Array.from(cache.values()).map(function (entry) { return fallback.put(entry); }))
                    .then(function () { return action(backend); });
            });
        }

        function setUser(nextUserId) {
            userId = nextUserId == null || nextUserId === '' ? null : String(nextUserId);
            cache = new Map();
            if (userId == null) { writeCount(); return Promise.resolve([]); }
            var bound = userId;
            return withFallback(function (b) { return b.all(); }).catch(function () { return []; }).then(function (rows) {
                if (bound !== userId) return list();
                (rows || []).forEach(function (entry) {
                    if (entry && String(entry.userId) === userId && entry.clientMessageId) cache.set(entry.key, entry);
                });
                writeCount();
                return list();
            });
        }

        function add(input) {
            if (userId == null) return Promise.reject(new Error('Chat outbox has no user'));
            var clientMessageId = input && input.clientMessageId ? String(input.clientMessageId) : newClientMessageId(input && input.prefix);
            if (!KEY_PATTERN.test(clientMessageId)) return Promise.reject(new Error('Invalid clientMessageId'));
            var entry = Object.assign({}, input, {
                key: keyFor(clientMessageId),
                clientMessageId: clientMessageId,
                userId: userId,
                state: (input && input.state) || 'queued',
                attempts: Number(input && input.attempts) || 0,
                createdAt: (input && input.createdAt) || new Date().toISOString()
            });
            delete entry.prefix;
            cache.set(entry.key, entry);
            writeCount();
            return withFallback(function (b) { return b.put(entry); }).catch(function () {}).then(function () { return entry; });
        }

        function get(clientMessageId) {
            return cache.get(keyFor(clientMessageId)) || null;
        }

        function update(clientMessageId, patch) {
            var current = get(clientMessageId);
            if (!current) return Promise.resolve(null);
            var next = Object.assign({}, current, patch, { key: current.key, userId: current.userId, clientMessageId: current.clientMessageId });
            cache.set(next.key, next);
            return withFallback(function (b) { return b.put(next); }).catch(function () {}).then(function () { return next; });
        }

        function remove(clientMessageId) {
            var key = keyFor(clientMessageId);
            var had = cache.delete(key);
            writeCount();
            if (!had) return Promise.resolve(false);
            return withFallback(function (b) { return b.remove(key); }).catch(function () {}).then(function () { return true; });
        }

        function list(channelId) {
            var rows = Array.from(cache.values());
            if (channelId != null) rows = rows.filter(function (entry) { return String(entry.channelId) === String(channelId); });
            return rows.sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
        }

        function clear() {
            cache = new Map();
            writeCount();
            return Promise.all([primary.clear().catch(function () {}), fallback.clear()]).then(function () {});
        }

        return {
            setUser: setUser,
            add: add,
            get: get,
            update: update,
            remove: remove,
            list: list,
            count: function () { return cache.size; },
            clear: clear,
            currentUserId: function () { return userId; },
            backendKind: function () { return backend.kind; }
        };
    }

    return {
        DB_NAME: DB_NAME,
        PENDING_KEY: PENDING_KEY,
        LEGACY_QUEUE_KEY: LEGACY_QUEUE_KEY,
        newClientMessageId: newClientMessageId,
        classifyFailure: classifyFailure,
        readBytes: readBytes,
        multipartBody: multipartBody,
        memoryBackend: memoryBackend,
        indexedDbBackend: indexedDbBackend,
        dropLegacyQueue: dropLegacyQueue,
        readPendingCount: readPendingCount,
        createOutbox: createOutbox
    };
}));
