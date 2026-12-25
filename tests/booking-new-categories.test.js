'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const model = require('../js/timeline-interaction-model');
const { findRoomConflictAmongCandidates } = require('../services/booking');
const { RESERVED_CATEGORY_KEYS } = require('../services/productCategories');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'booking.js'), 'utf8').replace(/\r\n/g, '\n');
function block(start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, start);
    return source.slice(from, to);
}

const product = (id, category, extra = {}) => ({ id, code: id, name: `Програма ${id}`, label: id, category, duration: 60, price: 100, ...extra });

function picker({ products, categories, park = true, maysternya = false }) {
    const dom = new JSDOM('<input id="programSearch"><div id="programCategoryChips"></div><div id="programsIcons"></div>', { runScripts: 'outside-only' });
    const w = dom.window;
    const state = { products, categories, requests: 0 };
    Object.assign(w, {
        BookingDrawerState: { selectedProgramCategory: 'all' },
        CATEGORY_ORDER_BOOKING: ['animation', 'show', 'quest', 'photo', 'masterclass', 'pinata', 'custom'],
        CATEGORY_NAMES_BOOKING: { animation: 'Анімація', custom: 'Інше' },
        PRODUCTS_CACHE_TTL: 300000,
        IS_MAYSTERNYA_DOLI_TIMELINE: maysternya,
        IS_TIMELINE_PARK_MODE: park,
        TimelineInteractionModel: model,
        getProducts: async () => state.products,
        apiGetProductCategories: async () => { state.requests += 1; return state.categories; },
        getTimelineProductsBusinessContext: () => 'event_genix',
        isParkTimelineBookingMode: () => park,
        isMaysternyaBookingContext: () => maysternya,
        escapeHtml: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
        debounce: fn => fn
    });
    // Card details have their own helpers; this test only looks at grouping and filtering.
    const helpers = new Set([...block('async function renderProgramIcons()', 'function selectProgram(')
        .matchAll(/(?<![.\w])([a-z_]\w*)\(/g)].map(match => match[1]));
    helpers.forEach(name => { if (!(name in w) && !['if', 'function', 'forEach'].includes(name)) w[name] = () => ''; });
    w.eval(`${block('let _programIconsHash', 'function bookingTimePreflightRole(').split('\nfunction renderProgramCategoryChips()')[0]}
        ${block('function renderProgramCategoryChips()', '\n}\n')}\n}
        ${block('async function renderProgramIcons()', 'function selectProgram(')}
        ${block('function updateSelectedProgramCards()', 'function setSelectedActivityPrograms(')}
        window.getSelectedActivityProgramIds = () => window.selectedIds || [];
        Object.assign(window, { renderProgramIcons, filterPrograms, renderProgramCategoryChips, updateSelectedProgramCards });`);
    const all = selector => [...w.document.querySelectorAll(selector)];
    return {
        w, state,
        headers: () => all('.category-header').map(item => item.textContent),
        chips: () => all('.program-category-chip').map(item => item.textContent.trim()),
        ids: () => all('.program-icon').map(item => item.dataset.programId),
        visible: () => all('.program-icon').filter(item => item.closest('.program-card-shell').style.display !== 'none').map(item => item.dataset.programId),
        clickChip: label => all('.program-category-chip').find(item => item.textContent.trim() === label).click()
    };
}

const described = (key, name, extra = {}) => ({ key, name, isActive: true, ...extra });

test('programs of a new category get a section and a chip before the catch-all one', async () => {
    const h = picker({
        products: [product('a', 'animation'), product('d', 'dyskoteky'), product('o', 'custom'),
            product('m', 'menu', { domain: 'kitchen', kitchenType: 'menu' })],
        categories: [described('animation', 'Анімація'), described('dyskoteky', 'Дискотеки <b>'), described('empty', 'Порожня')]
    });
    await h.w.renderProgramIcons();
    assert.deepEqual(h.headers(), ['Анімація', 'Дискотеки <b>', 'Інше']);
    assert.deepEqual(h.ids(), ['a', 'd', 'o']);
    assert.deepEqual(h.chips().slice(-2), ['Дискотеки <b>', 'Інше']);
    h.clickChip('Дискотеки <b>');
    assert.deepEqual(h.visible(), ['d']);
});

test('a switched-off category, added or built-in, is not offered for a new booking', async () => {
    const h = picker({
        products: [product('a', 'animation'), product('d', 'dyskoteky'), product('f', 'photo')],
        categories: [described('animation', 'Анімація'), described('dyskoteky', 'Дискотеки', { isActive: false }), described('photo', 'Фото', { isActive: false })]
    });
    await h.w.renderProgramIcons();
    assert.deepEqual(h.visible(), ['a']);
    assert.equal(h.chips().includes('Дискотеки'), false);
    assert.equal(h.chips().includes('Фото'), false);
    assert.equal(h.chips()[0], 'Усі');
    h.w.document.getElementById('programSearch').value = 'програма d';
    h.w.filterPrograms();
    assert.deepEqual(h.visible(), [], 'search does not bring it back');
});

test('an existing booking still shows its program from a switched-off category', async () => {
    const h = picker({
        products: [product('a', 'animation'), product('d', 'dyskoteky'), product('d2', 'dyskoteky')],
        categories: [described('dyskoteky', 'Дискотеки', { isActive: false })]
    });
    await h.w.renderProgramIcons();
    h.w.selectedIds = ['d'];
    h.w.updateSelectedProgramCards();
    assert.deepEqual(h.visible(), ['a', 'd']);
    h.w.selectedIds = [];
    h.w.updateSelectedProgramCards();
    h.w.filterPrograms();
    assert.deepEqual(h.visible(), ['a', 'd'], 'a mistaken click can be undone');
    assert.match(block('async function openBookingPanel(', '// v5.49: Reset program search'), /delete i\.dataset\.keptForBooking/);
});

test('without the category list programs stay visible and the list is asked for again', async () => {
    const h = picker({ products: [product('d', 'dyskoteky"]')], categories: null });
    await h.w.renderProgramIcons();
    assert.deepEqual(h.headers(), ['dyskoteky"]']);
    h.w.filterPrograms();
    assert.deepEqual(h.visible(), ['d']);
    h.state.categories = [described('dyskoteky"]', 'Дискотеки')];
    await h.w.renderProgramIcons();
    assert.deepEqual(h.headers(), ['Дискотеки']);
    assert.equal(h.state.requests, 2);
});

test('the usual catalog looks the same; other businesses keep their picker', async () => {
    const usual = picker({ products: [product('a', 'animation')], categories: [] });
    await usual.w.renderProgramIcons();
    assert.deepEqual(usual.visible(), ['a']);
    assert.deepEqual(usual.chips(), ['Усі', 'Анімація', 'WOW', 'Квести', 'Фото', 'МК', 'Піньяти', 'Інше']);
    for (const mode of [{ park: false }, { maysternya: true }]) {
        const h = picker({ products: [product('a', 'animation'), product('d', 'Гуртки')], categories: [], ...mode });
        await h.w.renderProgramIcons();
        assert.deepEqual(h.ids(), ['a']);
        assert.equal(h.state.requests, 0);
    }
});

test('room conflicts treat a new category exactly like an animation', () => {
    const base = { date: '2099-06-01', time: '11:30', duration: 60, room: 'Room A', status: 'confirmed', banquetGroupId: 'BG-1' };
    const kitchen = { ...base, id: 'k', category: 'kitchen', programCode: 'KITCHEN' };
    for (const category of ['animation', 'dyskoteky']) {
        const first = { ...base, id: 'a1', category };
        assert.equal(findRoomConflictAmongCandidates([kitchen, first]), null, category);
        assert.equal(findRoomConflictAmongCandidates([kitchen, first, { ...base, id: 'a2', category }])?.conflict.id, 'a2', category);
    }
});

test('a new category cannot take the key of a system one', () => {
    for (const key of ['banquet', 'kitchen', 'service', 'graduation', 'education', 'trampoline', 'activity']) {
        assert.ok([...RESERVED_CATEGORY_KEYS].includes(key), key);
    }
});
