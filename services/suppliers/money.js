'use strict';

/**
 * Exact money: whole kopecks and shares in BigInt, never a float. «0,1 + 0,2» and a price like 24,1250 per piece stay exact,
 * the only rounding is of a finished sum to a kopeck, half up.
 */

/** «24.5» with scale 4 → 245000n. The value comes from NUMERIC columns or from input.decimal(). */
function units(value, scale) {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value).trim());
    if (!match) throw new TypeError(`Not a decimal: ${value}`);
    const fraction = (match[3] || '').replace(/0+$/, '');
    if (fraction.length > scale) throw new TypeError(`Too many digits after the point: ${value}`);
    return BigInt(match[1] + match[2] + fraction.padEnd(scale, '0'));
}

function halfUp(numerator, denominator) {
    return (2n * numerator + denominator) / (2n * denominator);
}

/** The sum of `quantity` pieces in kopecks. The price has up to four digits after the point. */
function lineAmount(unitPrice, quantity) {
    return halfUp(units(unitPrice, 4) * BigInt(quantity), 100n);
}

/** `percent` has up to three digits after the point. */
function percentOf(kopecks, percent) {
    return halfUp(kopecks * units(percent, 3), 100000n);
}

/** What one needed piece costs when `kopecks` are divided between `quantity` of them. */
function perPiece(kopecks, quantity) {
    return halfUp(kopecks, BigInt(quantity));
}

const kopecks = value => units(value, 2);
/** 126000n → «1260.00», the same form as NUMERIC(14,2). */
const text = value => `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;

/** A price as an invoice has it: «24.1250» → «24.13», half up like every other sum. */
const twoDigits = value => text(halfUp(units(value, 4), 100n));

/** «2 400 ₴», «90,90 ₴»: a decimal text for people, in the same words as money() on the page of purchases. */
function words(value) {
    const [whole, part = ''] = String(value).split('.');
    const cents = part.replace(/0+$/, '');
    return whole.replace(/\B(?=(\d{3})+$)/g, '\u00a0') + (cents ? ',' + cents.padEnd(2, '0') : '') + '\u00a0₴';
}

module.exports = { kopecks, lineAmount, perPiece, percentOf, text, twoDigits, words };
