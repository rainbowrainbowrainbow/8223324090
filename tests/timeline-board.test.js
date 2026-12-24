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
    assert.match(css, /booking-block--time-overrun \.timeline-phone-booking-title \{ color: var\(--tb-text\); \}/);
});

test('a card too narrow for its name shows the short code instead', () => {
    assert.match(css, /\.timeline-phone-booking-code \{ display: none; \}/);
    const narrow = css.slice(css.indexOf('@container (max-width: 50px)'), css.indexOf('/* ---------- Афіша'));
    assert.match(narrow, /\.timeline-phone-booking-title[^{]*\{ display: none/);
    assert.match(narrow, /\.timeline-phone-booking-code \{\s*display: flex;/);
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
        let width = 1138;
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
        assert.ok(fitted * 40 <= width - 138 && fitted * 40 > width - 138 - 2, `40 quarters must fill the width, got ${fitted}`);

        width = 938;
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
        let resized = null;
        let redraws = 0;
        Object.defineProperty(scroll, 'offsetWidth', { get: () => outer });
        w.matchMedia = query => ({ matches: query.includes('1025'), addEventListener() {} });
        w.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} };
        w.setTimeout = callback => { callback(); return 0; };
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
