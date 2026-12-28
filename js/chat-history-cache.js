/**
 * Chat history cache: the conversation list and the latest messages of each
 * channel the user opened, kept on this device so the chat still reads without
 * a network.
 *
 * - Everything belongs to one user id. Switching to another user wipes the store
 *   first, and logout deletes the database (js/auth.js clearPrivateClientCaches).
 * - Each channel keeps its newest MESSAGE_LIMIT messages. A deleted message keeps
 *   only its place: its text and attachment are never stored.
 * - The staff list is stored as {id, displayName, avatarUrl} only: no phones, emails,
 *   roles or usernames. It lets names and avatars render offline.
 * - Storage is IndexedDB ('eg-chat-history'); without it the cache lives in memory
 *   for the life of the page.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatHistoryCache = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var DB_NAME = 'eg-chat-history';
    var STORE = 'entries';
    var OWNER_KEY = 'owner';
    var MESSAGE_LIMIT = 100;
    var CHANNEL_LIMIT = 300;
    var USER_LIMIT = 1000;

    function memoryBackend() {
        var items = new Map();
        return {
            kind: 'memory',
            get: function (key) { return Promise.resolve(items.has(key) ? items.get(key).value : undefined); },
            put: function (key, value) { items.set(key, { key: key, value: value }); return Promise.resolve(); },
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
                    request.onblocked = function () { opened = null; reject(new Error('chat history blocked')); };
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
                    tx.onabort = function () { reject(tx.error || new Error('chat history aborted')); };
                    requestPromise(work(tx.objectStore(STORE))).then(function (value) { result = value; }, function () {});
                });
            });
        }
        return {
            kind: 'indexeddb',
            get: function (key) {
                return run('readonly', function (store) { return store.get(key); }).then(function (row) { return row ? row.value : undefined; });
            },
            put: function (key, value) { return run('readwrite', function (store) { return store.put({ key: key, value: value }); }); },
            clear: function () { return run('readwrite', function (store) { return store.clear(); }); }
        };
    }

    // A deleted message keeps its place in the history, never its content.
    function storableMessage(msg, deletedIds) {
        if (!msg || typeof msg !== 'object') return null;
        var copy = {};
        Object.keys(msg).forEach(function (key) { copy[key] = msg[key]; });
        if (copy.deletedAt) {
            copy.content = '';
            copy.metadata = null;
            copy.replyContent = null;
            copy.reactions = [];
        }
        // Nor may its text stay on the device inside somebody's quote.
        if (copy.replyDeleted || (deletedIds && copy.replyTo && deletedIds[copy.replyTo])) {
            copy.replyDeleted = true;
            copy.replyContent = null;
            if (copy.metadata && copy.metadata.quote) copy.metadata = Object.assign({}, copy.metadata, { quote: null });
            copy.replyUsername = null;
            copy.replyUserId = null;
            copy.replyShortName = null;
            copy.replyPosition = null;
            copy.replyAvatarUrl = null;
        }
        return copy;
    }

    // Only what the chat needs to draw a name and an avatar.
    function storableUsers(users) {
        return (Array.isArray(users) ? users : [])
            .filter(function (user) { return user && typeof user === 'object' && user.id != null; })
            .slice(0, USER_LIMIT)
            .map(function (user) {
                return {
                    id: user.id,
                    displayName: user.displayName == null ? '' : String(user.displayName),
                    avatarUrl: user.avatarUrl ? String(user.avatarUrl) : null
                };
            });
    }

    function newestMessages(messages, limit) {
        var source = Array.isArray(messages) ? messages : [];
        var deletedIds = {};
        source.forEach(function (msg) { if (msg && msg.deletedAt) deletedIds[msg.id] = true; });
        var list = source
            .map(function (msg) { return storableMessage(msg, deletedIds); })
            .filter(function (msg) { return msg && msg.id != null && msg.seq != null; });
        list.sort(function (a, b) { return Number(a.seq) - Number(b.seq); });
        return list.slice(-(limit || MESSAGE_LIMIT));
    }

    function createHistoryCache(options) {
        var backend = (options && options.backend) || memoryBackend();
        var limit = (options && options.limit) || MESSAGE_LIMIT;
        var userId = null;
        var ready = Promise.resolve();

        function scoped(key) { return 'u:' + userId + ':' + key; }

        function whenUser() {
            return ready.then(function () { return userId != null; });
        }

        return {
            kind: backend.kind,
            limit: limit,
            // Another user's history is wiped before this one can read or write.
            setUser: function (nextUserId) {
                userId = nextUserId == null || nextUserId === '' ? null : String(nextUserId);
                var owner = userId;
                ready = owner == null ? Promise.resolve() : backend.get(OWNER_KEY).then(function (stored) {
                    if (stored === owner) return undefined;
                    return backend.clear().then(function () { return backend.put(OWNER_KEY, owner); });
                }).catch(function () { /* the cache is a convenience: never block the chat */ });
                return ready;
            },
            saveChannels: function (channels) {
                return whenUser().then(function (ok) {
                    if (!ok || !Array.isArray(channels)) return undefined;
                    return backend.put(scoped('channels'), { savedAt: Date.now(), channels: channels.slice(0, CHANNEL_LIMIT) });
                });
            },
            loadChannels: function () {
                return whenUser().then(function (ok) {
                    return ok ? backend.get(scoped('channels')) : undefined;
                }).then(function (row) { return row && Array.isArray(row.channels) ? row : null; });
            },
            saveUsers: function (users) {
                return whenUser().then(function (ok) {
                    if (!ok || !Array.isArray(users)) return undefined;
                    return backend.put(scoped('users'), { savedAt: Date.now(), users: storableUsers(users) });
                });
            },
            loadUsers: function () {
                return whenUser().then(function (ok) {
                    return ok ? backend.get(scoped('users')) : undefined;
                }).then(function (row) { return row && Array.isArray(row.users) ? row : null; });
            },
            saveMessages: function (channelId, messages) {
                return whenUser().then(function (ok) {
                    if (!ok || channelId == null) return undefined;
                    return backend.put(scoped('ch:' + channelId), { savedAt: Date.now(), messages: newestMessages(messages, limit) });
                });
            },
            loadMessages: function (channelId) {
                return whenUser().then(function (ok) {
                    return ok && channelId != null ? backend.get(scoped('ch:' + channelId)) : undefined;
                }).then(function (row) { return row && Array.isArray(row.messages) ? row : null; });
            },
            clear: function () {
                userId = null;
                ready = Promise.resolve();
                return backend.clear();
            }
        };
    }

    return {
        DB_NAME: DB_NAME,
        MESSAGE_LIMIT: MESSAGE_LIMIT,
        memoryBackend: memoryBackend,
        indexedDbBackend: indexedDbBackend,
        storableMessage: storableMessage,
        storableUsers: storableUsers,
        newestMessages: newestMessages,
        createHistoryCache: createHistoryCache
    };
}));
