/*
 * ChatComposer - per-conversation composer state for the CRM chat.
 *
 * Every chat channel and every thread keeps its own draft text, one pending
 * attachment, reply target, edit mode and self-destruct mode. Switching a chat
 * saves the state of the old one and restores the state of the new one, so
 * text, an attachment or an unfinished edit never travel between chats.
 *
 * Only the draft text is persisted (localStorage, one bucket per user id).
 * Files, reply targets and edit mode live in memory only.
 *
 * The module has no DOM access: chat-page.js owns the textarea and calls
 * save/load. That keeps it testable with `node --test`.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatComposer = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var STORAGE_PREFIX = 'chatComposerDrafts:v1:';
    var MAX_DRAFTS = 60;
    var MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
    var MAX_TEXT = 20000;

    function emptyState() {
        return { text: '', file: null, reply: null, edit: null, preEditText: '', selfDestruct: null };
    }

    function isEmptyState(state) {
        return !state ||
            (!state.text && !state.file && !state.reply && !state.edit && !state.selfDestruct);
    }

    // An unfinished edit holds the old message text in the textarea; what survives a
    // reload is the draft the person had before they started editing.
    function persistedText(state) {
        return state && state.edit ? String(state.preEditText || '') : String((state && state.text) || '');
    }

    function channelKey(channelId) {
        return channelId == null || channelId === '' ? '' : 'c:' + channelId;
    }

    function threadKey(threadId) {
        return threadId == null || threadId === '' ? '' : 't:' + threadId;
    }

    function createStore(options) {
        options = options || {};
        var storage = options.storage || null;
        var now = options.now || Date.now;
        var getUserId = options.getUserId || function () { return null; };
        var states = Object.create(null);
        var loadedFor = null; // user id the in-memory map was hydrated for

        function userId() {
            var id = getUserId();
            return id == null || id === '' ? null : String(id);
        }

        function storageKey(id) { return STORAGE_PREFIX + id; }

        function readBucket(id) {
            if (!storage || !id) return {};
            try {
                var parsed = JSON.parse(storage.getItem(storageKey(id)) || '{}');
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
            } catch (e) {
                return {};
            }
        }

        function writeBucket(id, bucket) {
            if (!storage || !id) return;
            try {
                if (Object.keys(bucket).length === 0) storage.removeItem(storageKey(id));
                else storage.setItem(storageKey(id), JSON.stringify(bucket));
            } catch (e) { /* storage full or blocked: drafts stay in memory */ }
        }

        // Drop everything held for another user before touching state.
        function ensureUser() {
            var id = userId();
            if (id === loadedFor) return id;
            states = Object.create(null);
            loadedFor = id;
            return id;
        }

        function persist(id) {
            if (!id) return;
            var bucket = {};
            var entries = [];
            Object.keys(states).forEach(function (key) {
                var state = states[key];
                var kept = persistedText(state);
                if (kept) entries.push({ key: key, text: kept, at: state.at || now() });
            });
            // Drafts only live in the bucket while they have text; keep the newest ones.
            var stale = readBucket(id);
            Object.keys(stale).forEach(function (key) {
                if (states[key]) return;
                var item = stale[key];
                if (item && typeof item.text === 'string' && item.text && now() - Number(item.at || 0) < MAX_AGE_MS) {
                    entries.push({ key: key, text: item.text, at: Number(item.at) || 0 });
                }
            });
            entries.sort(function (a, b) { return b.at - a.at; });
            entries.slice(0, MAX_DRAFTS).forEach(function (entry) {
                bucket[entry.key] = { text: entry.text, at: entry.at };
            });
            writeBucket(id, bucket);
        }

        return {
            channelKey: channelKey,
            threadKey: threadKey,

            /** Saves the state of one conversation. An empty state removes the entry. */
            save: function (key, state) {
                if (!key) return;
                var id = ensureUser();
                var next = {
                    text: String((state && state.text) || '').slice(0, MAX_TEXT),
                    file: (state && state.file) || null,
                    reply: (state && state.reply) || null,
                    edit: (state && state.edit) || null,
                    preEditText: String((state && state.preEditText) || '').slice(0, MAX_TEXT),
                    selfDestruct: (state && state.selfDestruct) || null,
                    at: now()
                };
                if (isEmptyState(next)) {
                    if (!states[key]) {
                        // Nothing in memory, but an old persisted draft must go too.
                        var bucket = readBucket(id);
                        if (bucket[key]) { delete bucket[key]; writeBucket(id, bucket); }
                        return;
                    }
                    delete states[key];
                } else {
                    states[key] = next;
                }
                // A conversation with no persisted text must also leave the bucket.
                var persisted = readBucket(id);
                if (!persistedText(next) && persisted[key]) { delete persisted[key]; writeBucket(id, persisted); }
                persist(id);
            },

            /** Returns a copy of the stored state, hydrating the draft text from storage. */
            load: function (key) {
                var result = emptyState();
                if (!key) return result;
                var id = ensureUser();
                var state = states[key];
                if (state) {
                    result.text = state.text;
                    result.file = state.file;
                    result.reply = state.reply;
                    result.edit = state.edit;
                    result.preEditText = state.preEditText;
                    result.selfDestruct = state.selfDestruct;
                    return result;
                }
                var item = readBucket(id)[key];
                if (item && typeof item.text === 'string' && now() - Number(item.at || 0) < MAX_AGE_MS) {
                    result.text = item.text;
                }
                return result;
            },

            /** Forgets one conversation, memory and storage. */
            clear: function (key) {
                if (!key) return;
                var id = ensureUser();
                delete states[key];
                var bucket = readBucket(id);
                if (bucket[key]) { delete bucket[key]; writeBucket(id, bucket); }
            },

            /** Forgets everything of the current user (logout). */
            clearAll: function () {
                var id = userId() || loadedFor;
                states = Object.create(null);
                loadedFor = userId();
                if (storage && id) {
                    try { storage.removeItem(storageKey(id)); } catch (e) { /* ignore */ }
                }
            },

            /** Keys that currently hold something; used by tests and diagnostics. */
            keys: function () { ensureUser(); return Object.keys(states); },

            emptyState: emptyState,
            isEmptyState: isEmptyState
        };
    }

    return {
        createStore: createStore,
        channelKey: channelKey,
        threadKey: threadKey,
        emptyState: emptyState,
        isEmptyState: isEmptyState,
        STORAGE_PREFIX: STORAGE_PREFIX,
        MAX_DRAFTS: MAX_DRAFTS,
        MAX_AGE_MS: MAX_AGE_MS
    };
}));
