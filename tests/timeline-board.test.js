'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const script = read('js/timeline-board.js');
const css = read('css/timeline-board.css');
const html = read('index.html');

test('the board look is limited to the park animator timeline on a computer', () => {
    const gate = script.slice(script.indexOf('function isBoard()'), script.indexOf('function button('));
    for (const required of ["contains('timeline-mode-park')", "contains('timeline-view-animators')", "!classes.contains('timeline-phone-layout')", 'matchMedia(DESKTOP)']) {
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
