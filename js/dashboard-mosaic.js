/**
 * The mosaic of the dashboard «Пазл»: which piece stands where. Pure functions, no DOM.
 *
 * A page is one ordered list of pieces for every device. The grid follows the free space, the pieces fill it in their
 * order, a neighbour grows over a hole, and what does not fit goes to the next screen instead of a long scroll.
 * Spec: docs/specs/dashboard-puzzle.md
 */
(function exposeDashboardMosaic(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.DashboardMosaic = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
    'use strict';

    const GAP = 10;
    // The lowest cell in which a title of two lines, a number and its caption still fit.
    const CELL_HEIGHT = 112;
    // [columns, rows] of a piece: «Цифра», «Рядок», «Картка», «Широка».
    const SPANS = Object.freeze({ s: [1, 1], m: [2, 1], l: [2, 2], x: [4, 2] });

    /**
     * Free space => cells. A full card takes two by two, so there are at most six of them on a big monitor, four on
     * a tablet, two or three on a phone held upright and two on a phone held sideways.
     */
    function gridFor(width, height) {
        const columns = width >= 940 ? 6 : width >= 560 ? 4 : 2;
        const most = columns === 2 ? 3 : 2;
        const cards = Math.floor((height + GAP) / (2 * (CELL_HEIGHT + GAP)));
        return { columns, rows: 2 * Math.max(1, Math.min(most, cards)) };
    }

    function emptyScreen(columns, rows) {
        const taken = Array.from({ length: rows }, () => Array(columns).fill(false));
        const area = (box, visit) => {
            for (let row = box.row; row < box.row + box.height; row++) {
                for (let column = box.column; column < box.column + box.width; column++) if (!visit(row, column)) return false;
            }
            return true;
        };
        return {
            isFree: box => box.row >= 0 && box.column >= 0 && box.row + box.height <= rows && box.column + box.width <= columns
                && area(box, (row, column) => !taken[row][column]),
            take: box => area(box, (row, column) => { taken[row][column] = true; return true; })
        };
    }

    // The four ways a piece may grow by one line of cells: to the right first, as one reads.
    const GROWTH = [
        box => [{ ...box, column: box.column + box.width, width: 1 }, { ...box, width: box.width + 1 }],
        box => [{ ...box, row: box.row + box.height, height: 1 }, { ...box, height: box.height + 1 }],
        box => [{ ...box, column: box.column - 1, width: 1 }, { ...box, column: box.column - 1, width: box.width + 1 }],
        box => [{ ...box, row: box.row - 1, height: 1 }, { ...box, row: box.row - 1, height: box.height + 1 }]
    ];

    /** What the piece can show: a chart with an axis, a list, one line or only a number. */
    const shapeOf = ({ width, height }) => (height < 2 ? (width < 2 ? 's' : 'm') : width < 2 ? 's' : width < 3 ? 'l' : 'x');

    /**
     * @param {Array<{type: string, size?: string}>} cards the page, in the order of the person
     * @returns {Array<Array<{type, index, row, column, width, height, shape}>>} screens; rows and columns from 0
     */
    function arrange(cards, { columns, rows }) {
        let waiting = cards.map(({ type, size }, index) => {
            const [width, height] = SPANS[size] || SPANS.l;
            return { type, index, width: Math.min(width, columns), height: Math.min(height, rows) };
        });
        const screens = [];
        while (waiting.length) {
            const screen = emptyScreen(columns, rows);
            const placed = [];
            waiting = waiting.filter(piece => {
                for (let row = 0; row < rows; row++) {
                    for (let column = 0; column < columns; column++) {
                        const box = { ...piece, row, column };
                        if (!screen.isFree(box)) continue;
                        screen.take(box);
                        placed.push(box);
                        return false;
                    }
                }
                return true;
            });
            // The last screen keeps its free rows for the next piece; every other one is filled to the edge.
            const bottom = waiting.length ? rows : Math.max(...placed.map(box => box.row + box.height));
            for (const grow of GROWTH) {
                placed.forEach((box, place) => {
                    for (let current = box; ; current = placed[place]) {
                        const [line, grown] = grow(current);
                        if (line.row + line.height > bottom || !screen.isFree(line)) break;
                        screen.take(line);
                        placed[place] = grown;
                    }
                });
            }
            screens.push(placed.map(box => ({ ...box, shape: shapeOf(box) })));
        }
        return screens;
    }

    return { GAP, SPANS, arrange, gridFor };
}));
