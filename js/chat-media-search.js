/* Ukrainian search over the built-in chat media catalog and the "Події" emoji list.
 *
 * Pure logic with no DOM access, so the browser picker and the node tests share it:
 *   var index = ChatMediaSearch.createIndex({ catalog: catalogJson, emoji: emojiUkJson });
 *   index.searchMedia('торт', { kind: 'sticker' | 'gif' | undefined }) -> catalog items, best first
 *   index.searchEmoji('кулька')                                        -> emoji strings, best first
 *
 * Matching is case-insensitive, ignores every apostrophe variant (п'ять / п’ять / пять),
 * treats ґ as г and ё/е alike, and expands each word through the emoji-uk.json keyword
 * groups, so a synonym finds the same things (спасибі finds "Дякую!").
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.ChatMediaSearch = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var APOSTROPHES = /['’ʼ`´′‘]/g;
    var MIN_PREFIX = 3;

    function normalize(value) {
        return String(value == null ? '' : value)
            .toLowerCase()
            .replace(APOSTROPHES, '')
            .replace(/ґ/g, 'г')
            .replace(/ё/g, 'е')
            .replace(/[^\p{L}\p{N}\s]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function tokenize(value) {
        var text = normalize(value);
        return text ? text.split(' ') : [];
    }

    // Two words are the same stem when one starts with the other and the shorter is
    // at least three letters (кулька / кульки, торт / тортик).
    function sameStem(a, b) {
        if (a === b) return true;
        var short = a.length <= b.length ? a : b;
        var long = a.length <= b.length ? b : a;
        return short.length >= MIN_PREFIX && long.indexOf(short) === 0;
    }

    function createIndex(source) {
        var catalog = (source && source.catalog) || {};
        var emojiItems = ((source && source.emoji && source.emoji.items) || []).filter(function (item) {
            return item && item.emoji && Array.isArray(item.keywords);
        });

        // Synonym groups: every keyword of one emoji means the same family of things.
        var groups = emojiItems.map(function (item) {
            var words = [];
            item.keywords.forEach(function (keyword) {
                tokenize(keyword).forEach(function (word) { if (words.indexOf(word) === -1) words.push(word); });
            });
            return { emoji: item.emoji, words: words, phrases: item.keywords.map(normalize) };
        });

        function synonymsOf(token) {
            var found = [];
            groups.forEach(function (group) {
                var hit = group.phrases.indexOf(token) !== -1 || group.words.some(function (word) { return word === token; });
                if (!hit) return;
                group.words.forEach(function (word) { if (word !== token && found.indexOf(word) === -1) found.push(word); });
            });
            return found;
        }

        function prepareMedia(item, kind) {
            return {
                item: item,
                kind: kind,
                title: tokenize(item.title),
                keywords: (item.keywords || []).reduce(function (all, keyword) { return all.concat(tokenize(keyword)); }, []),
                alt: tokenize(item.alt),
                pack: tokenize(item.pack)
            };
        }

        var mediaRows = []
            .concat((catalog.stickers || []).map(function (item) { return prepareMedia(item, 'sticker'); }))
            .concat((catalog.gifs || []).map(function (item) { return prepareMedia(item, 'gif'); }));

        // Score one query word against one row: 0 means "not found".
        function scoreWord(row, word, synonyms) {
            var best = 0;
            function consider(list, exact, stem) {
                for (var i = 0; i < list.length; i++) {
                    if (list[i] === word) { best = Math.max(best, exact); }
                    else if (sameStem(list[i], word)) { best = Math.max(best, stem); }
                }
            }
            consider(row.title, 10, 6);
            consider(row.keywords, 8, 5);
            consider(row.pack, 3, 2);
            consider(row.alt, 2, 1);
            if (!best) {
                for (var s = 0; s < synonyms.length; s++) {
                    var synonym = synonyms[s];
                    if (row.title.indexOf(synonym) !== -1 || row.keywords.indexOf(synonym) !== -1) { best = 4; break; }
                }
            }
            return best;
        }

        function searchMedia(query, options) {
            var kind = options && options.kind;
            var words = tokenize(query);
            var rows = mediaRows.filter(function (row) { return !kind || row.kind === kind; });
            if (!words.length) return rows.map(function (row) { return row.item; });
            var wordSynonyms = words.map(synonymsOf);
            var scored = [];
            rows.forEach(function (row, order) {
                var total = 0;
                for (var i = 0; i < words.length; i++) {
                    var score = scoreWord(row, words[i], wordSynonyms[i]);
                    if (!score) return; // every word must be found
                    total += score;
                }
                scored.push({ item: row.item, score: total, order: order });
            });
            scored.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
            return scored.map(function (entry) { return entry.item; });
        }

        function searchEmoji(query) {
            var words = tokenize(query);
            if (!words.length) return [];
            var scored = [];
            groups.forEach(function (group, order) {
                var total = 0;
                for (var i = 0; i < words.length; i++) {
                    var best = 0;
                    for (var j = 0; j < group.words.length; j++) {
                        if (group.words[j] === words[i]) best = Math.max(best, 8);
                        else if (sameStem(group.words[j], words[i])) best = Math.max(best, 5);
                    }
                    if (!best) return;
                    total += best;
                }
                scored.push({ emoji: group.emoji, score: total, order: order });
            });
            scored.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
            return scored.map(function (entry) { return entry.emoji; });
        }

        function findById(id) {
            for (var i = 0; i < mediaRows.length; i++) if (mediaRows[i].item.id === id) return mediaRows[i].item;
            return null;
        }

        return { searchMedia: searchMedia, searchEmoji: searchEmoji, findById: findById, synonymsOf: synonymsOf };
    }

    return { createIndex: createIndex, normalize: normalize, tokenize: tokenize };
}));
