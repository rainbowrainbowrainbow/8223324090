'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    canonicalPhone,
    normalizePhone,
    normalizedPhoneSql,
    phoneSearchDigits
} = require('../services/phone');

const CANON = '380671234567';

test('normalizePhone maps every Ukrainian format to 380XXXXXXXXX', () => {
    const inputs = [
        '+380671234567',
        '380671234567',
        '0671234567',
        '80671234567',
        '00380671234567',
        '671234567',
        '+380 67 123 45 67',
        '+38 (067) 123-45-67',
        '(067) 123-45-67',
        '067.123.45.67',
        '  067 123 45 67  ',
        '067/123/45/67'
    ];
    for (const raw of inputs) {
        assert.deepEqual(normalizePhone(raw), { digits: CANON, e164: `+${CANON}`, valid: true }, raw);
    }
});

test('normalizePhone rejects junk, names and implausible lengths', () => {
    const junk = [
        'Нема',
        'нема',
        'Олена',
        'Ivan Petrenko',
        '+к067',
        '12345',
        '1234567',
        '06712345',
        '067123456789',
        '+380 67 123 45',
        '+3806712345678',
        '067-123-45-67 Оля',
        '067+1234567',
        '++380671234567',
        '#0671234567',
        '0000000000x',
        '-',
        '—'
    ];
    for (const raw of junk) {
        const result = normalizePhone(raw);
        assert.equal(result.valid, false, raw);
        assert.equal(result.e164, null, raw);
    }
});

test('normalizePhone keeps raw digits for invalid values and handles empties', () => {
    assert.deepEqual(normalizePhone('12345'), { digits: '12345', e164: null, valid: false });
    assert.deepEqual(normalizePhone('Нема'), { digits: '', e164: null, valid: false });
    for (const empty of [null, undefined, '', '   ']) {
        assert.deepEqual(normalizePhone(empty), { digits: '', e164: null, valid: false });
    }
    assert.equal(normalizePhone(380671234567).valid, true, 'numbers are coerced to strings');
});

test('normalizePhone accepts foreign numbers only with an explicit international prefix', () => {
    assert.deepEqual(normalizePhone('+48 512 345 678'), { digits: '48512345678', e164: '+48512345678', valid: true });
    assert.deepEqual(normalizePhone('0048512345678'), { digits: '48512345678', e164: '+48512345678', valid: true });
    assert.equal(normalizePhone('48512345678').valid, false, 'no plus: ambiguous, not valid');
    assert.equal(normalizePhone('+1234567').valid, false, 'too short for E.164');
    assert.equal(normalizePhone('+1234567890123456').valid, false, 'too long for E.164');
});

test('canonicalPhone returns E.164 or null', () => {
    assert.equal(canonicalPhone('0671234567'), `+${CANON}`);
    assert.equal(canonicalPhone('Нема'), null);
});

test('phoneSearchDigits makes 0… and +380… queries meet in canonical digits', () => {
    assert.equal(phoneSearchDigits('+380 67 123 45 67'), CANON);
    assert.equal(phoneSearchDigits('(067) 123-45-67'), CANON);
    assert.equal(phoneSearchDigits('0671234567'), CANON);
    // Partial national prefixes are lifted to the 380 form.
    assert.equal(phoneSearchDigits('067 12'), '3806712');
    assert.equal(phoneSearchDigits('80671'), '380671');
    assert.equal(phoneSearchDigits('+38 067'), '38067');
    assert.equal(phoneSearchDigits('00380 67'), '38067');
    // Tail fragments stay as they are (substring match).
    assert.equal(phoneSearchDigits('45 67'), '4567');
    assert.equal(phoneSearchDigits('Олена'), '');
    assert.equal(phoneSearchDigits(''), '');
    assert.equal(phoneSearchDigits(null), '');
});

test('every partial search for a number is a substring of its canonical digits', () => {
    const queries = ['067', '0671', '067 123', '(067) 123-4', '+380 67', '380671', '4567', '123 45'];
    for (const q of queries) {
        assert.ok(CANON.includes(phoneSearchDigits(q)), q);
    }
});

test('normalizedPhoneSql mirrors normalizePhone for stored legacy formats', () => {
    const sql = normalizedPhoneSql('c.phone');
    assert.match(sql, /regexp_replace\(COALESCE\(c\.phone, ''\), '\\D', '', 'g'\)/);
    assert.match(sql, /'\^380\[0-9\]\{9\}\$' THEN/);
    assert.match(sql, /'\^0\[0-9\]\{9\}\$' THEN '38' \|\|/);
    assert.match(sql, /'\^80\[0-9\]\{9\}\$' THEN '3' \|\|/);
    assert.match(sql, /'\^00380\[0-9\]\{9\}\$' THEN substr\(/);
    assert.doesNotMatch(sql, /\$\d/, 'no bind parameters inside the expression');

    // Emulate the SQL CASE in JS to prove it agrees with normalizePhone on valid UA input.
    const emulate = (stored) => {
        const d = String(stored ?? '').replace(/\D/g, '');
        if (/^380\d{9}$/.test(d)) return d;
        if (/^80\d{9}$/.test(d)) return `3${d}`;
        if (/^0\d{9}$/.test(d)) return `38${d}`;
        if (/^00380\d{9}$/.test(d)) return d.slice(2);
        if (/^[1-9]\d{8}$/.test(d) && !String(stored).trim().startsWith('+')) return `380${d}`;
        return d;
    };
    assert.match(sql, /'\^\[1-9\]\[0-9\]\{8\}\$' AND TRIM\(COALESCE\(c\.phone, ''\)\) NOT LIKE '\+%' THEN '380' \|\|/);
    for (const stored of ['+380671234567', '0671234567', '380 67 123 45 67', '8 067 123 45 67', '00380671234567', '67 123 45 67']) {
        assert.equal(emulate(stored), normalizePhone(stored).digits, stored);
    }
});
