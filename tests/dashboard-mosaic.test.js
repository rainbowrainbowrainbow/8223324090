'use strict';

// The mosaic of the dashboard «Пазл»: where every piece stands on a phone, a tablet and a big monitor.
const test = require('node:test');
const assert = require('node:assert/strict');
const { arrange, gridFor, SPANS } = require('../js/dashboard-mosaic');
const { SIZES } = require('../js/dashboard-pages-model');
const { DEFAULT_WIDGETS } = require('../config/roles');
const { startingPages } = require('../services/dashboardPages');

const PHONE = { columns: 2, rows: 4 };
const TALL_PHONE = { columns: 2, rows: 6 };
const TABLET = { columns: 4, rows: 4 };
const MONITOR = { columns: 6, rows: 4 };
const SIDEWAYS = { columns: 4, rows: 2 };

const cards = text => text.split(' ').map((size, index) => ({ type: 'card' + index, size }));

/** Draws a screen with one letter for every piece; a cell taken twice fails at once. */
function draw(screen, { columns, rows }) {
    const cells = Array.from({ length: rows }, () => Array(columns).fill('.'));
    for (const { index, row, column, width, height } of screen) {
        for (let y = row; y < row + height; y++) {
            for (let x = column; x < column + width; x++) {
                assert.equal(cells[y][x], '.', 'two pieces in one cell');
                cells[y][x] = String.fromCharCode(97 + index);
            }
        }
    }
    return cells.map(line => line.join(''));
}
const picture = (list, grid) => arrange(list, grid).map(screen => draw(screen, grid).join('/'));

test('the grid follows the free space: six full cards on a monitor, four on a tablet, two or three on a phone', () => {
    const full = (width, height) => { const { columns, rows } = gridFor(width, height); return [columns, rows, columns * rows / 4]; };
    for (const [place, width, height, expected] of [
        ['phone 390×844', 366, 690, [2, 4, 2]], ['tall phone 412×1000', 388, 850, [2, 6, 3]], ['the narrowest phone', 256, 500, [2, 4, 2]],
        ['phone held sideways', 820, 240, [4, 2, 2]], ['a very low window', 820, 90, [4, 2, 2]],
        ['tablet', 744, 850, [4, 4, 4]], ['laptop', 1040, 600, [6, 4, 6]], ['big monitor', 1660, 940, [6, 4, 6]], ['200% zoom', 696, 300, [4, 2, 2]]
    ]) assert.deepEqual(full(width, height), expected, place);
});

test('pieces keep their order, neighbours close the holes and the rest goes to the next screen', () => {
    assert.deepEqual(picture(cards('l m s s x l m'), MONITOR), ['aabbcd/aaeeee/ffeeee/ffgggg']);
    assert.deepEqual(picture(cards('l m s s x l m'), TABLET), ['aabb/aacd/eeee/eeee', 'ffgg/ffgg/..../....']);
    assert.deepEqual(picture(cards('l m s s x l m'), PHONE), ['aa/aa/bb/cd', 'ee/ee/ff/ff', 'gg/../../..']);
    assert.deepEqual(picture(cards('l m s s x l m'), TALL_PHONE), ['aa/aa/bb/cd/ee/ee', 'ff/ff/gg/../../..']);
    assert.deepEqual(picture(cards('l m s s x l m'), SIDEWAYS), ['aabb/aacd', 'eeee/eeee', 'ffgg/ffgg']);
    assert.deepEqual(picture([], MONITOR), []);
});

test('the shape tells what fits: a number, a line, a card or a wide chart', () => {
    const shapes = (list, grid) => arrange(list, grid).map(screen => screen.map(piece => piece.shape).join('')).join(' ');
    assert.equal(shapes(cards('l m s s x l m'), MONITOR), 'lmssxlm');
    assert.equal(shapes(cards('l m l'), MONITOR), 'lll', 'the second piece has grown over a hole and has become a card');
    assert.equal(shapes(cards('x l'), PHONE), 'll', 'a wide piece is a full card on a phone');
    assert.equal(shapes(cards('s'), PHONE), 'm');
    assert.deepEqual(Object.keys(SPANS), [...SIZES], 'every size of the saved set has its place');
    assert.equal(arrange([{ type: 'tasks', size: 'huge' }], MONITOR)[0][0].height, 2, 'an unknown size is a full card');
});

test('any set of pieces stands without losses, overlaps and big holes', () => {
    let seed = 20261230;
    const random = limit => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
    let [screens, holes] = [0, 0];
    for (let turn = 0; turn < 3000; turn++) {
        const list = cards(Array.from({ length: 1 + random(14) }, () => SIZES[random(4)]).join(' '));
        const grid = [MONITOR, TABLET, PHONE, TALL_PHONE, SIDEWAYS][turn % 5];
        const result = arrange(list, grid);
        assert.deepEqual(result.flat().map(piece => piece.index).sort((a, b) => a - b), list.map((_, index) => index));
        result.forEach((screen, place) => {
            const lines = draw(screen, grid);
            // The last screen may end earlier: its free rows wait for the next piece.
            const used = place < result.length - 1 ? lines : lines.slice(0, lines.findLastIndex(line => /[^.]/.test(line)) + 1);
            const empty = used.join('').split('.').length - 1;
            assert.ok(empty <= 1, `${list.map(card => card.size).join('')}: ${lines.join('/')}`);
            screens += 1;
            holes += empty;
        });
    }
    assert.ok(holes / screens < 0.001, `${holes} holes in ${screens} screens`);
});

test('the starting pages of every role stand without a hole on every device', () => {
    for (const role of Object.keys(DEFAULT_WIDGETS)) {
        for (const page of startingPages({ id: 1, username: 'synthetic', role })) {
            for (const grid of [MONITOR, TABLET, PHONE, TALL_PHONE, SIDEWAYS]) {
                const screens = arrange(page.cards, grid);
                screens.forEach((screen, place) => {
                    const lines = draw(screen, grid);
                    const used = place < screens.length - 1 ? lines : lines.slice(0, lines.findLastIndex(line => /[^.]/.test(line)) + 1);
                    assert.doesNotMatch(used.join('/'), /\./, `${role}, ${page.id}, ${grid.columns} columns`);
                });
                assert.ok(screens.length <= (grid === PHONE || grid === SIDEWAYS ? 6 : 4), `${role}, ${page.id}: ${screens.length} screens`);
            }
        }
    }
});
