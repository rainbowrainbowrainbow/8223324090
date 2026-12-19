'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fit } = require('../js/chat-popup-position.js');

const screen = { left: 8, top: 8, right: 392, bottom: 592 };
const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
const placed = (rect, move) => ({ left: rect.left + move.dx, top: rect.top + move.dy });

test('a pop-up that already fits is not moved', () => {
    assert.deepEqual(fit(box(100, 100, 200, 100), screen), { dx: 0, dy: 0, maxHeight: null, maxWidth: null });
});

test('each edge pushes the pop-up back inside', () => {
    assert.equal(fit(box(-60, 100, 240, 44), screen).dx, 68);
    assert.equal(fit(box(300, 100, 240, 44), screen).dx, -148);
    assert.equal(fit(box(100, -30, 240, 44), screen).dy, 38);
    assert.equal(fit(box(100, 580, 240, 44), screen).dy, -32);
});

test('without room above the message, the reactions open below it', () => {
    const bubble = box(60, 12, 60, 40);
    const rect = box(60, -36, 230, 44);
    assert.equal(placed(rect, fit(rect, screen, { flip: bubble })).top, bubble.bottom + 8);
});

test('without room below, it opens above', () => {
    const anchor = box(60, 540, 60, 40);
    const rect = box(60, 588, 230, 44);
    assert.equal(placed(rect, fit(rect, screen, { flip: anchor })).top, 540 - 8 - 44);
});

test('a tall menu above its button becomes shorter instead of covering the button', () => {
    const rect = box(20, -100, 200, 400); // its button starts at 300
    const move = fit(rect, screen, { shrink: true });
    assert.equal(move.maxHeight, 292);
    assert.equal(placed(rect, move).top + move.maxHeight, 300);
});

test('a pop-up taller than the screen is limited to the screen', () => {
    const rect = box(20, 50, 200, 900);
    const move = fit(rect, screen);
    assert.equal(move.maxHeight, 584);
    assert.equal(placed(rect, move).top, 8);
});

test('a pop-up wider than the screen keeps its start visible', () => {
    const rect = box(-40, 50, 500, 40);
    assert.equal(placed(rect, fit(rect, screen)).left, 8);
});

test('every floating chat element goes through the shared positioning', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', 'js', 'chat-page.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '..', 'chat.html'), 'utf8');
    assert.ok(html.indexOf('js/chat-popup-position.js') > 0 && html.indexOf('js/chat-popup-position.js') < html.indexOf('js/chat-page.js'));
    ['picker, { flip: bubble', '_wallpaperPopup,', 'moreMenu,', 'panel,', '_stickerPanel,', '_gifPanel,', '_plusMenu,', '_slashPopup,']
        .forEach(call => assert.ok(page.includes('_keepPopupInView(' + call), call));
});

test('a pop-up wider than the screen is narrowed instead of running past the right edge', () => {
    const move = fit(box(10, 100, 360, 100), { left: 8, top: 8, right: 312, bottom: 560 });
    assert.equal(move.maxWidth, 304);
    assert.equal(10 + move.dx, 8);
});

test('hover buttons do not slide down over a message whose top is scrolled away', () => {
    assert.equal(fit(box(100, -14, 180, 36), screen, { maxDrop: 30 }).dy, 22);
    assert.equal(fit(box(100, -200, 180, 36), screen, { maxDrop: 30 }).dy, 30);
});

test('hover buttons slide left of the round scroll button instead of going under it', () => {
    const avoid = { left: 250, top: 100, right: 290, bottom: 140 };
    const over = fit(box(120, 105, 160, 36), screen, { avoid });
    assert.equal(120 + over.dx + 160, avoid.left - 8);
    assert.equal(over.dy, 0);
    assert.equal(fit(box(120, 200, 160, 36), screen, { avoid }).dx, 0);
    // No room on the left: stay inside the screen rather than leave it.
    assert.equal(fit(box(60, 105, 240, 36), screen, { avoid }).dx, 0);
});

test('an unsent message keeps its own buttons free of the hover buttons', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'chat.css'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(css, /\.chat-message\.is-failed:hover \.chat-msg-actions \{\n\s+display: none;/);
});
