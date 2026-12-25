'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const script = read('js/timeline-board.js');
const css = read('css/timeline-board.css');
const html = read('index.html');

// One row of the day board. jsdom measures nothing, so the rectangles are given.
function dayGrid(cards) {
    const dom = new JSDOM('<body class="timeline-board-day"><div id="timelineLines"><div class="line-grid"></div></div></body>', { runScripts: 'outside-only' });
    const { window: w } = dom;
    w.HTMLCanvasElement.prototype.getContext = () => null;
    const grid = w.document.querySelector('.line-grid');
    grid.getBoundingClientRect = () => ({ left: 0, right: 1000, top: 0, bottom: 84 });
    const elements = cards.map(({ left, width, title = '', tile = false, code = ['ГВ'] }) => {
        const el = w.document.createElement('div');
        el.className = `booking-block${tile ? ' booking-block--tile' : ''}`;
        el.title = title;
        el.style.width = `${width}px`;
        el.innerHTML = '<span class="timeline-phone-booking-summary"><span class="timeline-booking-time">13:00–14:00</span><span class="timeline-phone-booking-title"></span><span class="timeline-phone-booking-code"></span></span>';
        el.querySelector('.timeline-phone-booking-code').innerHTML = code.map(token => `<span>${token}</span>`).join('');
        el.querySelector('.timeline-phone-booking-title').textContent = title;
        el.getBoundingClientRect = () => ({ left, right: left + width, width, top: 4, bottom: 80, height: 76 });
        grid.appendChild(el);
        return el;
    });
    w.eval(read('js/timeline-cards.js'));
    w.TimelineCards.layout(grid);
    return { cards: elements, close: () => w.close() };
}

test('the board look is limited to the park timeline on a computer', () => {
    const gate = script.slice(script.indexOf('function isBoard()'), script.indexOf('function button('));
    for (const required of ["contains('timeline-mode-park')", "contains('timeline-view-animators')", "contains('timeline-view-rooms')", "!classes.contains('timeline-phone-layout')", 'matchMedia(DESKTOP)']) {
        assert.ok(gate.includes(required), `missing gate: ${required}`);
    }
    const selectors = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g)
        .map(item => item.trim()).filter(item => !item.startsWith('@'));
    const unscoped = selectors.filter(item => !item.includes('timeline-board') && !item.includes('tboard-'));
    assert.deepEqual(unscoped, []);
});

test('the board presses canonical controls and never renders booking details itself', () => {
    assert.doesNotMatch(script, /bookingDetails|bookingModal|showBookingDetails|\bfetch\(|\bapi[A-Z]/);
    for (const [, selector] of script.matchAll(/'#(?:periodSelector|timelineHeaderFilters) (\.[\w-]+)\[data-/g)) {
        assert.ok(html.includes(selector.slice(1)), `no canonical control for ${selector}`);
    }
    assert.match(script, /byId\('exportPdfBtn'\)\?\.click\(\)/);
    assert.match(script, /openTimelineCreateBookingFromToolbar\(\)/);
    assert.match(script, /tools\.create\.hidden = viewer\(\)/);
});

test('an overrun card keeps readable text on its light background', () => {
    const titles = css.match(/[^{}]*\.timeline-phone-booking-title[^{}]*\{[^}]*\}/g).filter(rule => /[^-]color:/.test(rule));
    assert.ok(titles.length > 0);
    for (const rule of titles) assert.match(rule, /[^-]color: var\(--tb-text\)/);
    assert.match(css, /booking-block--time-overrun \.timeline-booking-time \{ color: var\(--tb-now\); \}/);
});

test('a card too narrow for its name shows the short code instead', () => {
    assert.match(css, /\.booking-block--code \.timeline-phone-booking-title \{ display: none; \}/);
    assert.match(css, /\.booking-block--code \.timeline-phone-booking-code \{ display: flex; \}/);
    const grid = dayGrid([
        { left: 0, width: 60, title: 'Гарна Вечірка' },
        { left: 100, width: 220, title: 'Гарна Вечірка' }
    ]);
    try {
        const [narrow, wide] = grid.cards;
        assert.deepEqual([narrow, wide].map(card => card.classList.contains('booking-block--code')), [true, false]);
        assert.deepEqual([narrow, wide].map(card => card.classList.contains('booking-block--narrow')), [true, false]);
        assert.equal(narrow.title, 'Гарна Вечірка', 'the full name stays available on hover');
        assert.equal(narrow.style.width, '60px', 'the card keeps the width of its time');
    } finally { grid.close(); }
});

test('the board assets load after the files they build on', () => {
    assert.ok(html.indexOf('css/timeline-board.css') > html.indexOf('css/pages-shell.css'));
    assert.ok(html.indexOf('js/timeline-board.js') > html.indexOf('js/timeline.js'));
});

test('the day grid fits the whole day into the width until the larger scale is chosen', async () => {
    const dom = new JSDOM(`<body class="timeline-dashboard-page timeline-mode-park timeline-view-animators">
        <div id="periodSelector"><button class="period-btn active" data-period="1"></button><button class="period-btn" data-period="7"></button></div>
        <div class="schedule-command-center"></div><div id="timelineScroll"></div></body>`, { url: 'https://timeline.test/', runScripts: 'outside-only' });
    try {
        const w = dom.window;
        const redraws = [];
        let width = 1146;
        let desktop = true;
        w.matchMedia = query => ({ matches: query.includes('1025') && desktop, addEventListener() {} });
        w.CONFIG = { TIMELINE: { CELL_WIDTH: 50, CELL_MINUTES: 15 } };
        w.AppState = { zoomLevel: 60, selectedDate: new Date('2026-12-26T12:00:00') };
        w.getTimeRange = () => ({ start: 10, end: 20 });
        w.renderTimeline = () => redraws.push(w.CONFIG.TIMELINE.CELL_WIDTH);
        Object.defineProperty(w, 'innerWidth', { value: 1440, configurable: true });
        Object.defineProperty(w.document.getElementById('timelineScroll'), 'clientWidth', { get: () => width });
        const ui = read('js/ui.js');
        w.eval(ui.slice(ui.indexOf('function _timelineBaseCellWidth('), ui.indexOf('function timelineOuterHeight(')));
        w.eval(script);
        if (w.document.readyState === 'loading') await new Promise(resolve => w.document.addEventListener('DOMContentLoaded', resolve, { once: true }));

        w.applyTimelineResponsiveDensity();
        assert.equal(w.CONFIG.TIMELINE.CELL_MINUTES, 15, 'the board always counts in quarters of an hour');
        const fitted = w.CONFIG.TIMELINE.CELL_WIDTH;
        assert.ok(fitted * 40 <= width - 146 && fitted * 40 > width - 146 - 2, `40 quarters must fill the width, got ${fitted}`);

        width = 946;
        assert.equal(w.applyTimelineResponsiveDensity(), true);
        assert.ok(w.CONFIG.TIMELINE.CELL_WIDTH * 40 <= 800);

        const [fit, large] = w.document.querySelectorAll('.tboard-scale .tboard-segment');
        w.document.body.classList.replace('timeline-view-animators', 'timeline-view-rooms');
        large.click();
        assert.ok(w.CONFIG.TIMELINE.CELL_WIDTH >= 50, 'the larger scale is wider and also works for rooms');
        assert.equal(w.localStorage.length, 1);
        fit.click();
        assert.ok(w.CONFIG.TIMELINE.CELL_WIDTH * 40 <= 800);

        desktop = false;
        assert.equal(w.TimelineBoard.dayScale(), '', 'the phone and narrow screens keep their own scale');
        await new Promise(resolve => setImmediate(resolve)); // the queued repaint must run before the window closes
    } finally { dom.window.close(); }
});

test('the scroll bar that a redraw shows and hides never starts another redraw', async () => {
    const dom = new JSDOM(`<body class="timeline-dashboard-page timeline-mode-park timeline-view-animators">
        <div id="periodSelector"><button class="period-btn active" data-period="1"></button></div>
        <div class="schedule-command-center"></div>
        <div id="timelineScroll"><div id="timelineLines"><div></div></div></div></body>`, { url: 'https://timeline.test/', runScripts: 'outside-only' });
    try {
        const w = dom.window;
        const scroll = w.document.getElementById('timelineScroll');
        let outer = 1152;
        let bar = 0;
        let redraws = 0;
        Object.defineProperty(scroll, 'offsetWidth', { get: () => outer });
        w.matchMedia = query => ({ matches: query.includes('1025'), addEventListener() {} });
        w.setTimeout = callback => { callback(); return 0; };
        const resized = () => w.dispatchEvent(new w.Event('resize'));
        let drawnWidth = 0;
        w.applyTimelineResponsiveDensity = () => {
            const changed = drawnWidth !== outer - bar;
            drawnWidth = outer - bar;
            return changed;
        };
        w.renderTimeline = () => { redraws += 1; };
        w.eval(script);
        if (w.document.readyState === 'loading') await new Promise(resolve => w.document.addEventListener('DOMContentLoaded', resolve, { once: true }));

        resized();
        assert.equal(redraws, 1);
        for (const width of [6, 0, 6, 0]) { bar = width; resized(); }
        assert.equal(redraws, 1, 'the bar alone must not redraw the day');
        outer = 812; // the booking panel opened beside the board
        resized();
        assert.equal(redraws, 2, 'a new free width still redraws it');
        await new Promise(resolve => setImmediate(resolve));
    } finally { dom.window.close(); }
});

test('«Свята» and «Кімнати» are switched through the canonical view module', () => {
    for (const view of ['animators', 'rooms']) assert.ok(script.includes(`window.TimelineView?.set?.('${view}')`));
    assert.match(css, /timeline-view-rooms #mainApp \.line-grid > :is\(\.booking-block\.is-room-timeline-activity-card, \.timeline-room-service-marker\)/);
});

test('a short event shows its name beside it only when the free space is enough', () => {
    const grid = dayGrid([
        { left: 0, width: 26, title: 'Піньята', tile: true },
        { left: 26, width: 26, title: 'Піньята', tile: true },
        { left: 200, width: 26, title: 'Піньята', tile: true },
        { left: 290, width: 200, title: 'Квест' }
    ]);
    try {
        const captioned = grid.cards.slice(0, 3).map(card => card.classList.contains('booking-block--captioned'));
        assert.deepEqual(captioned, [false, true, false], 'the neighbour stands too close to the first and to the third');
        assert.deepEqual(grid.cards.slice(0, 3).map(card => card.style.width), ['26px', '26px', '26px']);
    } finally { grid.close(); }
});

test('the number of a tile keeps clear of its edges and is hidden when it cannot', () => {
    // Without a canvas a character counts as 0.6 of the font size: three digits need 19.8, 18 and 16.2 px.
    const grid = dayGrid([
        { left: 0, width: 23, tile: true, code: ['140'] },
        { left: 100, width: 21, tile: true, code: ['140'] },
        { left: 200, width: 17, tile: true, code: ['140'] },
        { left: 300, width: 16, tile: true, code: ['140'] }
    ]);
    try {
        assert.deepEqual(grid.cards.map(card => card.style.getPropertyValue('--tb-title-size')), ['11px', '10px', '9px', '9px']);
        assert.deepEqual(grid.cards.map(card => card.classList.contains('booking-block--icon-only')), [false, false, false, true]);
    } finally { grid.close(); }
});

test('a changed width redraws the day only after the opened card gets its focus back', async () => {
    const dom = new JSDOM(`<body class="timeline-dashboard-page timeline-mode-park timeline-view-rooms">
        <div id="periodSelector"><button class="period-btn active" data-period="1"></button></div>
        <div class="schedule-command-center"></div>
        <div id="timelineScroll"><div id="timelineLines"><div class="booking-block" role="button" tabindex="0"></div></div></div>
        <aside id="bookingPanel" class="hidden"></aside>
        <div class="modal hidden"><button></button></div></body>`, { url: 'https://timeline.test/', runScripts: 'outside-only' });
    try {
        const w = dom.window;
        const { document } = w;
        const settle = () => new Promise(resolve => setTimeout(resolve, 400));
        let width = 1158;
        let redraws = 0;
        w.matchMedia = query => ({ matches: query.includes('1025'), addEventListener() {} });
        w.applyTimelineResponsiveDensity = () => true;
        w.renderTimeline = () => { redraws += 1; };
        Object.defineProperty(document.getElementById('timelineScroll'), 'offsetWidth', { get: () => width });
        w.eval(script);
        await settle();
        redraws = 0;

        const card = document.querySelector('.booking-block');
        const modal = document.querySelector('.modal');
        card.focus();
        width = 1000;
        w.dispatchEvent(new w.Event('resize'));
        await settle();
        assert.equal(redraws, 0, 'the details of the pressed card are still loading');

        modal.classList.remove('hidden');
        document.activeElement.blur();
        await settle();
        assert.equal(redraws, 0, 'the dialog is open');

        modal.classList.add('hidden');
        card.focus();
        await settle();
        assert.equal(redraws, 0, 'the card has its focus back');

        card.blur();
        await settle();
        assert.equal(redraws, 1, 'the postponed redraw is not lost');

        card.focus();
        document.getElementById('bookingPanel').classList.remove('hidden');
        width = 700;
        w.dispatchEvent(new w.Event('resize'));
        await settle();
        assert.equal(redraws, 2, 'the opened booking panel narrows the board at once');
    } finally { dom.window.close(); }
});

test('a half-hour card puts its code in two lines only when one line is too narrow', () => {
    const grid = dayGrid([
        { left: 0, width: 38, title: 'Анімація 30', code: ['АН', '30'] },
        { left: 60, width: 60, title: 'Анімація 30', code: ['АН', '30'] },
        { left: 200, width: 122, title: 'Анімація 30', code: ['АН', '30'] }
    ]);
    try {
        const having = name => grid.cards.map(card => card.classList.contains(`booking-block--${name}`));
        assert.deepEqual(having('narrow'), [true, true, false], 'the start time stands beside the icon only where it fits');
        assert.deepEqual(having('code-wrap'), [true, false, false]);
        assert.deepEqual(having('code'), [true, true, false]);
    } finally { grid.close(); }
});

test('category names come from the shared list and an unknown category looks like «Інше»', async () => {
    const dom = new JSDOM('<body></body>', { url: 'https://timeline.test/', runScripts: 'outside-only' });
    try {
        const w = dom.window;
        let answer = { ok: false };
        const requested = [];
        w.getAuthHeaders = () => ({});
        w.apiFetchWithAuthRetry = async url => { requested.push(url); return answer; };
        w.eval(read('js/category-look.js'));
        assert.equal(w.CategoryLook.icon('robots'), w.CategoryLook.icon('custom'));
        assert.equal(w.CategoryLook.className('robots'), 'category-look--gray');
        assert.equal(w.CategoryLook.className('constructor'), 'category-look--gray');
        assert.equal(await w.CategoryLook.load(), false, 'a refused request keeps the built-in names');
        assert.equal(w.CategoryLook.list().find(item => item.key === 'pinata').name, 'Піньяти');

        w.TimelineBusinessContext = { current: () => ({ key: 'other_place' }) };
        answer = { ok: true, json: async () => ({ categories: [
            { key: 'pinata', name: 'Піньяти й сюрпризи', isActive: true },
            { key: 'photo', name: 'Фото', isActive: false }
        ] }) };
        assert.equal(await w.CategoryLook.load(), true);
        assert.deepEqual(Array.from(w.CategoryLook.list(), item => item.name), ['Піньяти й сюрпризи']);
        await w.CategoryLook.load();
        assert.equal(requested.length, 2, 'one request for each business');
        const look = read('css/category-look.css');
        assert.equal(w.CategoryLook.colors.length, 11);
        for (const { key } of w.CategoryLook.colors) {
            assert.ok(look.includes(`.category-look--${key} `), `no colour class for ${key}`);
            assert.equal(look.split(`--category-${key}: #`).length - 1, 2, `${key} needs a shade in each theme`);
        }
    } finally { dom.window.close(); }
});

test('a chosen icon and colour repaint what is on screen; an unknown value keeps the default', async () => {
    const dom = new JSDOM('<body></body>', { url: 'https://timeline.test/', runScripts: 'outside-only' });
    try {
        const w = dom.window;
        w.getAuthHeaders = () => ({});
        w.apiFetchWithAuthRetry = async () => ({ ok: true, json: async () => ({ categories: [
            { key: 'show', name: 'Шоу', isActive: true, icon: 'rocket', color: 'red' },
            { key: 'photo', name: 'Фото', isActive: false, icon: null, color: 'pink' },
            { key: 'quest', name: 'Квести', isActive: true, icon: 'no-such-icon', color: 'constructor' }
        ] }) });
        w.eval(read('js/category-look.js'));
        const look = w.CategoryLook;
        const defaults = { show: look.icon('show'), photo: look.icon('photo'), quest: look.icon('quest'), questClass: look.className('quest') };
        const card = w.document.createElement('div');
        card.className = 'booking-block';
        card.innerHTML = `${look.chip('show')}<b>назва</b>`;
        look.apply(card, 'show');
        w.document.body.append(card);
        assert.equal(await look.load(), true);
        assert.equal(card.className, 'booking-block category-look--red');
        const chip = card.querySelector('.category-chip');
        assert.ok(chip.classList.contains('category-look--red'));
        assert.notEqual(look.icon('show'), defaults.show);
        const rocket = w.document.createElement('span');
        rocket.innerHTML = look.drawing('rocket');
        assert.equal(chip.innerHTML, rocket.innerHTML);
        assert.equal(card.querySelector('b').textContent, 'назва', 'only the chip is redrawn');
        assert.equal(look.className('photo'), 'category-look--pink', 'a hidden category keeps its look on old bookings');
        assert.equal(look.icon('photo'), defaults.photo);
        assert.equal(look.icon('quest'), defaults.quest);
        assert.equal(look.className('quest'), defaults.questClass);
        const icons = look.iconGroups.flatMap(group => Array.from(group.icons, icon => icon.key));
        assert.equal(new Set(icons).size, 43);
        assert.equal(icons.length, 43);
    } finally { dom.window.close(); }
});
