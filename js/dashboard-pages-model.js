/**
 * Pages of the dashboard «Пазл»: one description of a person's set for the server and the browser.
 * Pure functions, no DOM and no requests. Every change returns a new set. Spec: docs/specs/dashboard-puzzle.md
 */
(function exposeDashboardPagesModel(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DashboardPagesModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
    'use strict';

    // Pages everybody starts with. A person may rename or remove them; the ids stay.
    const STARTING_PAGES = Object.freeze({ overview: 'Огляд', team: 'Команда', business: 'Бізнес' });
    const SIZES = Object.freeze(['s', 'm', 'l', 'x']);
    const LIMITS = Object.freeze({ pages: 12, cards: 30, name: 40 });
    const OWN_PAGE_ID = /^own-[a-z0-9]{4,20}$/;
    const CARD_TYPE = /^[a-z][a-z0-9_]{0,79}$/;

    const isPageId = id => typeof id === 'string' && (Object.hasOwn(STARTING_PAGES, id) || OWN_PAGE_ID.test(id));
    // Control characters and halves of a broken emoji cannot be stored by the database.
    const cleanName = name => (typeof name === 'string' ? [...name.replace(/[\p{Cc}\p{Cs}\s]+/gu, ' ').trim()].slice(0, LIMITS.name).join('').trim() : '');
    const pageName = page => page.name || STARTING_PAGES[page.id] || 'Моя сторінка';

    /**
     * The same set written in one way: only known keys, always in the same order, so two sets can be compared as text.
     * What cannot be read is left out and named in `problems`: the server refuses to save such a set, a reader shows the rest.
     */
    function normalizePages(input, { isKnownCard = () => true } = {}) {
        const problems = [];
        const pages = [];
        const report = (when, code) => { if (when) problems.push(code); return when; };
        if (report(!Array.isArray(input) || !input.length, 'no_pages')) return { pages, problems };
        for (const source of input) {
            if (report(pages.length === LIMITS.pages, 'too_many_pages')) break;
            if (report(!source || !isPageId(source.id) || !Array.isArray(source.cards), 'bad_page')) continue;
            if (report(pages.some(page => page.id === source.id), 'repeated_page')) continue;
            const name = cleanName(source.name);
            if (report(!name && !STARTING_PAGES[source.id], 'no_name')) continue;
            const cards = [];
            for (const card of source.cards) {
                if (report(cards.length === LIMITS.cards, 'too_many_cards')) break;
                if (report(!card || !CARD_TYPE.test(card.type) || !isKnownCard(card.type), 'unknown_card')) continue;
                if (report(cards.some(item => item.type === card.type), 'repeated_card')) continue;
                cards.push(SIZES.includes(card.size) ? { type: card.type, size: card.size } : { type: card.type });
            }
            pages.push(name && name !== STARTING_PAGES[source.id] ? { id: source.id, name, cards } : { id: source.id, cards });
        }
        return { pages, problems };
    }

    const samePages = (a, b) => JSON.stringify(normalizePages(a).pages) === JSON.stringify(normalizePages(b).pages);

    // --- Changes. An impossible one returns the same set, so nothing has to be saved. ---

    const replacePage = (pages, id, change) => pages.map(page => (page.id === id ? change(page) : page));

    function move(list, from, to) {
        if (from < 0 || to < 0 || from === to || to >= list.length) return list;
        const next = list.slice();
        next.splice(to, 0, ...next.splice(from, 1));
        return next;
    }

    function addPage(pages, page) {
        if (pages.length >= LIMITS.pages || pages.some(item => item.id === page.id)) return pages;
        const added = normalizePages([{ cards: [], ...page }]).pages;
        return added.length ? [...pages, ...added] : pages;
    }

    const ownPageId = (random = Math.random) => 'own-' + Math.floor((1 + random()) * 36 ** 7).toString(36);

    function renamePage(pages, id, value) {
        const name = cleanName(value);
        // An empty name returns the starting one; an own page has nothing to return to.
        if (!name && !STARTING_PAGES[id]) return pages;
        return normalizePages(replacePage(pages, id, page => ({ ...page, name }))).pages;
    }

    // The last page stays: a dashboard without pages would have nothing to open.
    const removePage = (pages, id) => (pages.length > 1 ? pages.filter(page => page.id !== id) : pages);
    const movePage = (pages, id, to) => move(pages, pages.findIndex(page => page.id === id), to);

    function addCard(pages, id, card) {
        return replacePage(pages, id, page => (page.cards.length >= LIMITS.cards || page.cards.some(item => item.type === card.type)
            ? page : { ...page, cards: [...page.cards, card] }));
    }

    const removeCard = (pages, id, type) => replacePage(pages, id, page => ({ ...page, cards: page.cards.filter(card => card.type !== type) }));
    const moveCard = (pages, id, type, to) => replacePage(pages, id, page => ({ ...page, cards: move(page.cards, page.cards.findIndex(card => card.type === type), to) }));
    const resizeCard = (pages, id, type, size) => replacePage(pages, id, page => ({ ...page, cards: page.cards.map(card => (card.type === type ? { type, size } : card)) }));

    return {
        STARTING_PAGES, SIZES, LIMITS,
        addCard, addPage, moveCard, movePage, normalizePages, ownPageId, pageName, removeCard, removePage, renamePage, resizeCard, samePages
    };
}));
