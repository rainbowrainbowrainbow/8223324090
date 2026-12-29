/*
 * ChatMentionMarks - which mentions of this person nobody has looked at yet.
 *
 * The server lists the mentions after the read position of a chat (`channel.unreadMentions`). That
 * position jumps to the end once the newest message is on screen, so a mention higher up would be
 * counted as read without being seen. Such ones are kept on this device until they were on screen.
 * A mention read on another device leaves with the server's list.
 *
 * Kept in localStorage per user: ids and numbers only, no text. No DOM access.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatMentionMarks = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var PREFIX = 'chatMentionMarks:v1:';
    var MAX_SEEN = 200;
    var MAX_KEPT = 100;
    var MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

    function createStore(options) {
        var storage = options.storage || null;
        var getUserId = options.getUserId;
        var now = options.now || Date.now;
        var loadedFor;
        var data;

        function load() {
            var id = String(getUserId() || '');
            if (id === loadedFor) return data;
            loadedFor = id;
            var saved = null;
            try { saved = id && storage ? JSON.parse(storage.getItem(PREFIX + id) || 'null') : null; } catch (e) { /* unreadable: start anew */ }
            data = {
                seen: saved && Array.isArray(saved.seen) ? saved.seen : [],
                kept: (saved && Array.isArray(saved.kept) ? saved.kept : []).filter(function (item) {
                    return item && item.id && now() - Number(item.at || 0) < MAX_AGE_MS;
                })
            };
            return data;
        }

        function save() {
            if (!loadedFor || !storage) return;
            try { storage.setItem(PREFIX + loadedFor, JSON.stringify(data)); } catch (e) { /* stays in memory */ }
        }

        function keep(channelId, item) {
            if (data.kept.some(function (other) { return other.id === item.id; })) return;
            data.kept.push({ id: item.id, seq: Number(item.seq) || 0, root: item.threadRootId || item.root || null, channel: String(channelId), at: now() });
            data.kept = data.kept.slice(-MAX_KEPT);
        }

        function afterReadPosition(channel) {
            var read = Number(channel.lastReadSeq) || 0;
            return (channel.unreadMentions || []).filter(function (item) { return Number(item.seq) > read; });
        }

        /** Mentions of one chat nobody looked at, oldest first: [{ id, seq, root }]. */
        function list(channel) {
            var marks = load();
            var result = new Map();
            marks.kept.forEach(function (item) { if (item.channel === String(channel.id)) result.set(item.id, item); });
            afterReadPosition(channel).forEach(function (item) {
                result.set(Number(item.id), { id: Number(item.id), seq: Number(item.seq), root: item.threadRootId || null });
            });
            marks.seen.forEach(function (id) { result.delete(id); });
            return Array.from(result.values()).sort(function (a, b) { return a.seq - b.seq; });
        }

        return {
            list: list,

            /** A live mention. The chat may have been marked read before this event came. */
            add: function (channel, item) {
                load();
                var mark = { id: Number(item.id), seq: Number(item.seq) || 0, threadRootId: item.threadRootId || null };
                if (mark.seq > (Number(channel.lastReadSeq) || 0)) {
                    channel.unreadMentions = (channel.unreadMentions || []).filter(function (other) { return Number(other.id) !== mark.id; }).concat(mark);
                } else {
                    keep(channel.id, mark);
                    save();
                }
            },

            /** Call before the read position of the chat moves on this device. */
            keepUnseen: function (channel) {
                var left = list(channel);
                if (!left.length) return;
                left.forEach(function (item) { keep(channel.id, item); });
                save();
            },

            /** The message was on screen, or it is gone. */
            see: function (ids) {
                var marks = load();
                ids.forEach(function (id) {
                    id = Number(id);
                    if (marks.seen.indexOf(id) === -1) marks.seen.push(id);
                    marks.kept = marks.kept.filter(function (item) { return item.id !== id; });
                });
                marks.seen = marks.seen.slice(-MAX_SEEN);
                save();
            }
        };
    }

    return { createStore: createStore };
}));
