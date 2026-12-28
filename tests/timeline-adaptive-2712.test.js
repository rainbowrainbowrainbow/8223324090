'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

function section(file, from, to) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8');
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end);
}

test('the desktop menu focuses the first rendered action and restores its opener', () => {
    const dom = new JSDOM(`<button id="timelineViewPanelToggle"></button>
        <div id="timelineViewPanel" hidden>
            <div style="display:none"><button id="filter">All</button></div>
            <button id="exportTimelineBtn">Export</button>
        </div>`, { runScripts: 'outside-only' });
    const w = dom.window;
    try {
        const toggle = w.document.getElementById('timelineViewPanelToggle');
        const action = w.document.getElementById('exportTimelineBtn');
        action.getClientRects = () => [{ width: 70, height: 30 }];
        w.syncTimelineViewPanelBadge = () => {};
        w.eval(section('app.js', 'function setTimelineViewPanelOpen(', 'function syncTimelinePeriodSelector('));
        w.initTimelineViewPanel();
        toggle.focus();
        toggle.click();
        assert.equal(w.document.activeElement.id, action.id);
        w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
        assert.equal(w.document.activeElement.id, toggle.id);
        assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    } finally { w.close(); }
});

test('the desktop quarter-hour scale does not replace the selected smaller-screen interval', () => {
    const dom = new JSDOM('<body class="timeline-dashboard-page timeline-mode-park"><div id="timelineScroll"></div><div class="timeline-container"></div></body>',
        { url: 'https://timeline.test/', runScripts: 'outside-only' });
    const w = dom.window;
    try {
        w.CONFIG = { TIMELINE: { CELL_MINUTES: 60, CELL_WIDTH: 100 } };
        w.AppState = { selectedDate: new w.Date('2026-11-06T12:00:00'), zoomLevel: 60 };
        w.getTimeRange = () => ({ start: 12, end: 20 });
        w.matchMedia = () => ({ matches: false });
        w.TimelineBoard = { dayScale: () => w.innerWidth >= 1025 ? 'fit' : '', nameColumnWidth: 146 };
        Object.defineProperty(w.document.getElementById('timelineScroll'), 'clientWidth', { get: () => w.innerWidth - 282 });
        w.eval(section('ui.js', 'function _timelineBaseCellWidth(', 'function timelineOuterHeight('));
        for (const [width, expected] of [[1024, 60], [1280, 15], [1440, 15], [1024, 60]]) {
            w.innerWidth = width;
            w.applyTimelineResponsiveDensity();
            assert.equal(w.AppState.zoomLevel, expected);
            assert.equal(w.CONFIG.TIMELINE.CELL_MINUTES, expected);
            assert.equal(w.document.querySelector('.timeline-container').dataset.zoom, String(expected));
        }
    } finally { w.close(); }
});

test('park week cards support focus, Enter and Space through the existing click listener', () => {
    const dom = new JSDOM(`<body class="timeline-mode-park"><div class="day-section" data-date="2026-11-06">
        <div class="mini-booking-block" data-booking-id="fixture"></div></div></body>`, { runScripts: 'outside-only' });
    const w = dom.window;
    try {
        const calls = [];
        w.AppState = {};
        w.setTimelineDateInUrl = () => {};
        w.showBookingDetails = (id, options) => calls.push([id, options.triggerEl]);
        w.eval(section('timeline.js', 'function attachMultiDayListeners()', 'async function renderMultiDayTimeline('));
        w.attachMultiDayListeners();
        const card = w.document.querySelector('.mini-booking-block');
        assert.equal(card.tabIndex, 0);
        assert.equal(card.getAttribute('role'), 'button');
        card.focus();
        assert.equal(w.document.activeElement, card);
        for (const key of ['Escape', 'Enter', ' ']) {
            const event = new w.KeyboardEvent('keydown', { key, cancelable: true, bubbles: true });
            card.dispatchEvent(event);
            assert.equal(event.defaultPrevented, key !== 'Escape');
        }
        assert.deepEqual(calls, [['fixture', card], ['fixture', card]]);
    } finally { w.close(); }
});

test('the fitted link overlay follows the measured grid even when the page scrollbar appears later', () => {
    const dom = new JSDOM('<div id="timelineScroll" style="--timeline-content-width:1151px"><div id="timelineLines"></div></div>', { runScripts: 'outside-only' });
    const w = dom.window;
    try {
        const scroll = w.document.getElementById('timelineScroll');
        Object.defineProperty(scroll, 'clientWidth', { value: 1158 });
        let mode = 'fit';
        w.TimelineBoard = { dayScale: () => mode };
        w.BANQUET_LINK_SVG_NS = 'http://www.w3.org/2000/svg';
        w.eval(section('timeline.js', 'function ensureBanquetLinkLayer()', 'function timelineLineNameHasLongWord('));
        const layer = w.ensureBanquetLinkLayer();
        assert.equal(layer.getAttribute('width'), '1151');
        assert.equal(layer.style.width, '1151px');
        assert.equal(layer.getAttribute('viewBox').split(' ')[2], '1151');
        mode = 'large';
        scroll.style.setProperty('--timeline-content-width', '2200px');
        assert.equal(w.ensureBanquetLinkLayer().getAttribute('width'), '2200');
        mode = '';
        scroll.style.setProperty('--timeline-content-width', '750px');
        assert.equal(w.ensureBanquetLinkLayer().getAttribute('width'), '1158');
    } finally { w.close(); }
});
