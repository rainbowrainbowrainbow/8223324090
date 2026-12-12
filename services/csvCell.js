'use strict';

/**
 * C-17: one CSV cell for spreadsheet export (`;` separated).
 * Values starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed
 * with `'` so Excel and Google Sheets keep them as text instead of running
 * them as formulas; this also keeps `+380…` phones from turning into numbers.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

function escapeCsvCell(value) {
    if (value === null || value === undefined || value === '') return '';
    let s = String(value);
    if (FORMULA_START.test(s)) s = `'${s}`;
    if (/[;"\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

module.exports = { escapeCsvCell };
