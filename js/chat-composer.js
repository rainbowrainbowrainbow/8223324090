/*
 * ChatComposer - per-conversation composer state for the CRM chat.
 *
 * Every chat channel and every thread keeps its own draft text, one pending
 * attachment, reply target, edit mode and self-destruct mode. Switching a chat
 * saves the state of the old one and restores the state of the new one, so
 * text, an attachment or an unfinished edit never travel between chats.
 *
 * Persisted (localStorage, one bucket per user id): the draft text, the quote it answers
 * and the NAME of an unsent attachment. File bytes and edit mode live in memory only, so
 * after a reload the state carries `missingFile` and the person has to add the file again.
 *
 * Several tabs share the bucket. Each store remembers what it last saw there ("base"):
 * a tab whose draft was not edited takes the newer one, a tab whose draft was edited too
 * gets a conflict and writes nothing until the person chooses (`resolve`).
 * Two tabs can also write at the same moment, each before it sees the other. An entry
 * therefore names the drafts it grew from ("line"): when ours is not among them, the other
 * tab never saw it, and that is a conflict too.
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
    var CONFLICT_PREFIX = 'chatComposerConflicts:v1:';
    var MAX_DRAFTS = 60;
    var MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
    var MAX_TEXT = 20000;
    var MAX_QUOTE = 200;
    var MAX_LINE = 20;
    var LOST_BASE = '?'; // equals no signature: both sides count as edited

    function emptyState() {
        return { text: '', file: null, missingFile: '', reply: null, edit: null, preEditText: '', selfDestruct: null };
    }

    function isEmptyState(state) {
        return !state ||
            (!state.text && !state.file && !state.missingFile && !state.reply && !state.edit && !state.selfDestruct);
    }

    // An unfinished edit holds the old message text in the textarea; what survives a
    // reload is the draft the person had before they started editing.
    function persistedText(state) {
        return state && state.edit ? String(state.preEditText || '') : String((state && state.text) || '');
    }

    // What other tabs and the next page load may know about a draft; null when there is nothing.
    function toEntry(state, at) {
        if (!state) return null;
        var text = persistedText(state);
        var fileName = state.file ? String(state.file.name || 'file') : String(state.missingFile || '');
        var reply = state.reply && state.reply.id != null ? state.reply : null;
        if (!text && !fileName && !reply) return null;
        var entry = { text: text, at: at };
        if (fileName) entry.fileName = fileName;
        if (reply) {
            entry.reply = {
                id: reply.id,
                displayName: reply.displayName || '',
                username: reply.username || '',
                content: String(reply.content || '').slice(0, MAX_QUOTE)
            };
            if (reply.quote) entry.reply.quote = reply.quote;
        }
        return entry;
    }

    // Same content, same signature: the time of saving does not make a draft different.
    function signature(entry) {
        if (!entry) return '';
        return JSON.stringify([entry.text || '', entry.fileName || '', entry.reply ? String(entry.reply.id) + (entry.reply.quote ? ' ' + entry.reply.quote : '') : '']);
    }

    // Short name of a draft version for the "line" of an entry.
    function versionId(sig) {
        var hash = 5381;
        for (var i = 0; i < sig.length; i++) hash = ((hash * 33) ^ sig.charCodeAt(i)) >>> 0;
        return hash.toString(36) + '.' + sig.length.toString(36);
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
        var session = options.session || null; // this tab only: the unresolved side of a conflict
        var now = options.now || Date.now;
        var getUserId = options.getUserId || function () { return null; };
        var onChange = options.onChange || function () {}; // a draft may read differently now
        var states = Object.create(null);
        var bases = Object.create(null); // key -> signature this tab last saw in the bucket
        var lines = Object.create(null); // key -> versions this tab's draft grew from
        var wrote = Object.create(null); // key -> the base is this tab's own write
        var loadedFor = null; // user id the in-memory map was hydrated for

        function userId() {
            var id = getUserId();
            return id == null || id === '' ? null : String(id);
        }

        function storageKey(id) { return STORAGE_PREFIX + id; }

        function readMap(area, name) {
            if (!area) return {};
            try {
                var parsed = JSON.parse(area.getItem(name) || '{}');
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
            } catch (e) {
                return {};
            }
        }

        function writeMap(area, name, map) {
            if (!area) return;
            try {
                if (Object.keys(map).length === 0) area.removeItem(name);
                else area.setItem(name, JSON.stringify(map));
            } catch (e) { /* storage full or blocked: drafts stay in memory */ }
        }

        function usable(item) {
            return !!item && typeof item.text === 'string' &&
                !!(item.text || item.fileName || item.reply) &&
                now() - Number(item.at || 0) < MAX_AGE_MS;
        }

        function readEntry(id, key) {
            if (!id) return null;
            var item = readMap(storage, storageKey(id))[key];
            return usable(item) ? item : null;
        }

        // Touches one key only, so this tab never rewrites other chats with its own old copies.
        function writeEntry(id, key, entry) {
            if (!id) return;
            var bucket = readMap(storage, storageKey(id));
            if (entry) {
                entry.line = lines[key] || [];
                bucket[key] = entry;
            }
            else delete bucket[key];
            var kept = {};
            Object.keys(bucket)
                .filter(function (name) { return usable(bucket[name]); })
                .sort(function (a, b) { return Number(bucket[b].at) - Number(bucket[a].at); })
                .slice(0, MAX_DRAFTS)
                .forEach(function (name) { kept[name] = bucket[name]; });
            writeMap(storage, storageKey(id), kept);
            // Read back: when the write was refused, the base must stay what is really stored.
            bases[key] = signature(readEntry(id, key));
            wrote[key] = true;
        }

        // This tab now knows the stored draft: whatever it writes next grew from it.
        function takeBase(key, stored) {
            bases[key] = signature(stored);
            wrote[key] = false;
            if (!stored) return;
            var line = (Array.isArray(stored.line) ? stored.line : []).concat(versionId(bases[key]));
            lines[key] = line.slice(-MAX_LINE);
        }

        // Drop everything held for another user before touching state.
        function ensureUser() {
            var id = userId();
            if (id === loadedFor) return id;
            states = Object.create(null);
            bases = Object.create(null);
            lines = Object.create(null);
            wrote = Object.create(null);
            loadedFor = id;
            return id;
        }

        function copyState(state) {
            var result = emptyState();
            if (state) Object.keys(result).forEach(function (name) { result[name] = state[name]; });
            return result;
        }

        // The attachment in memory stays: another tab knows its name at most.
        function adopt(state, entry) {
            var next = copyState(state);
            if (next.edit) next.preEditText = entry ? entry.text : '';
            else next.text = entry ? entry.text : '';
            next.reply = entry && entry.reply ? entry.reply : null;
            next.missingFile = !next.file && entry && entry.fileName ? entry.fileName : '';
            return next;
        }

        function remember(key, state) {
            if (isEmptyState(state)) delete states[key];
            else states[key] = state;
        }

        // Keeps the losing side of an open conflict over a reload of this tab.
        function rememberConflict(id, key, entry, base) {
            if (!session || !id) return;
            var name = CONFLICT_PREFIX + id;
            var map = readMap(session, name);
            if (!entry && !map[key]) return;
            if (entry) map[key] = { entry: entry, base: base };
            else delete map[key];
            writeMap(session, name, map);
        }

        // Compares this tab's draft with the bucket: 'same', 'mine', 'other' or 'conflict'.
        function compare(key, mine, stored) {
            var mineSig = signature(mine);
            var storedSig = signature(stored);
            var base = bases[key];
            if (mineSig === storedSig) return 'same';
            if (base === undefined) return mine ? 'mine' : 'keep'; // an empty field that never loaded the draft is no deletion
            if (storedSig === base) return 'mine';
            if (mineSig === base) {
                // Our own write was replaced by a tab that had not seen it.
                if (mine && stored && wrote[key] && Array.isArray(stored.line) &&
                    stored.line.indexOf(versionId(mineSig)) === -1) {
                    bases[key] = LOST_BASE;
                    return 'conflict';
                }
                return 'other';
            }
            if (!stored) return 'mine';        // sent or cleared elsewhere, still being written here
            if (!mine) return 'keep';          // sent or cleared here, rewritten elsewhere
            return 'conflict';
        }

        var store = {
            channelKey: channelKey,
            threadKey: threadKey,

            /**
             * What the chat list shows, { key: { text, fileName } }: this tab's own draft, or a newer
             * one of another tab. Reads only. A quote without a word is no draft to show.
             */
            drafts: function () {
                var id = ensureUser();
                var bucket = id ? readMap(storage, storageKey(id)) : {};
                var result = {};
                Object.keys(bucket).concat(Object.keys(states)).forEach(function (key) {
                    if (result[key]) return;
                    var stored = usable(bucket[key]) ? bucket[key] : null;
                    var mine = toEntry(states[key], 0);
                    var entry = mine && signature(mine) !== bases[key] ? mine : stored;
                    if (entry && (entry.text.trim() || entry.fileName)) {
                        result[key] = { text: entry.text.trim(), fileName: entry.fileName || '' };
                    }
                });
                return result;
            },

            /**
             * Saves the state of one conversation. An empty state removes the entry.
             * Returns null, or what another tab changed meanwhile:
             *   { adopted: state } - this tab had no edits, here is the newer draft to show;
             *   { conflict: entry } - both tabs edited it, nothing was written.
             */
            save: function (key, state) {
                if (!key) return null;
                var id = ensureUser();
                var next = copyState(state);
                next.text = String(next.text || '').slice(0, MAX_TEXT);
                next.preEditText = String(next.preEditText || '').slice(0, MAX_TEXT);
                next.missingFile = next.file ? '' : String(next.missingFile || '');
                var mine = toEntry(next, now());
                var stored = readEntry(id, key);
                var verdict = compare(key, mine, stored);
                if (verdict === 'other') {
                    next = adopt(next, stored);
                    remember(key, next);
                    takeBase(key, stored);
                    rememberConflict(id, key, null);
                    return { adopted: copyState(next) };
                }
                remember(key, next);
                if (verdict === 'conflict') {
                    rememberConflict(id, key, mine, bases[key]);
                    return { conflict: stored };
                }
                rememberConflict(id, key, null);
                if (verdict === 'same') { if (bases[key] !== signature(stored)) takeBase(key, stored); }
                else if (verdict === 'mine') writeEntry(id, key, mine);
                return null;
            },

            /** Returns a copy of the stored state; `conflict` is set when another tab edited it too. */
            load: function (key) {
                var result = emptyState();
                if (!key) return result;
                var id = ensureUser();
                var stored = readEntry(id, key);
                var state = states[key];
                if (!state) {
                    var kept = session && id ? readMap(session, CONFLICT_PREFIX + id)[key] : null;
                    if (kept && kept.entry) {
                        state = adopt(null, kept.entry);
                        states[key] = state;
                        bases[key] = kept.base;
                    }
                }
                if (!state) {
                    takeBase(key, stored);
                    return adopt(result, stored);
                }
                var verdict = compare(key, toEntry(state, 0), stored);
                if (verdict === 'other') {
                    state = adopt(state, stored);
                    remember(key, state);
                    takeBase(key, stored);
                }
                result = copyState(state);
                if (verdict === 'conflict') result.conflict = stored;
                return result;
            },

            /** Ends a conflict: 'mine' overwrites the other draft, 'other' takes it. Returns the result. */
            resolve: function (key, choice, state) {
                if (!key) return emptyState();
                var id = ensureUser();
                var stored = readEntry(id, key);
                var next = choice === 'other' ? adopt(state, stored) : copyState(state);
                remember(key, next);
                rememberConflict(id, key, null);
                takeBase(key, stored);
                writeEntry(id, key, toEntry(next, now()));
                return copyState(next);
            },

            /** True for the storage key that holds the drafts of the current user. */
            ownsStorageKey: function (name) {
                var id = userId();
                return !!id && (name == null || name === storageKey(id));
            },

            /** Forgets one conversation, memory and storage (a newer draft of another tab stays). */
            clear: function (key) {
                if (!key) return;
                var id = ensureUser();
                delete states[key];
                rememberConflict(id, key, null);
                var stored = readEntry(id, key);
                if (bases[key] === undefined || signature(stored) === bases[key]) writeEntry(id, key, null);
            },

            /** Forgets everything of the current user (logout). */
            clearAll: function () {
                var id = userId() || loadedFor;
                states = Object.create(null);
                bases = Object.create(null);
                lines = Object.create(null);
                wrote = Object.create(null);
                loadedFor = userId();
                if (id) {
                    writeMap(storage, storageKey(id), {});
                    writeMap(session, CONFLICT_PREFIX + id, {});
                }
            },

            /** Keys that currently hold something; used by tests and diagnostics. */
            keys: function () { ensureUser(); return Object.keys(states); },

            emptyState: emptyState,
            isEmptyState: isEmptyState
        };
        ['save', 'resolve', 'clear', 'clearAll'].forEach(function (name) {
            var act = store[name];
            store[name] = function () {
                var result = act.apply(store, arguments);
                onChange();
                return result;
            };
        });
        return store;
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
