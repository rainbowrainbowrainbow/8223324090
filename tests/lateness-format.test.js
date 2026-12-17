'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

function loadFormatter() {
    const ui = read('js', 'ui.js');
    const start = ui.indexOf('function formatLatenessMinutes(');
    const source = ui.slice(start, ui.indexOf('\n}', start) + 2);
    return vm.runInNewContext(`${source}\nformatLatenessMinutes`, {});
}

test('Г27: lateness under an hour stays «+N хв», from an hour it reads «8 год 4 хв»', () => {
    const format = loadFormatter();
    assert.equal(format(7, { plus: true }), '+7 хв');
    assert.equal(format(59, { plus: true }), '+59 хв');
    assert.equal(format(484, { plus: true }), '8 год 4 хв');
    assert.equal(format(120), '2 год');
    assert.equal(format(45), '45 хв');
    assert.equal(format(12, { compact: true }), '+12');
    assert.equal(format(61, { compact: true }), '1 год 1 хв');
    for (const empty of [0, -3, null, undefined, 'abc']) assert.equal(format(empty, { plus: true }), '');
});

test('Г27: every lateness text uses the one shared formatter', () => {
    const staff = read('js', 'staff-page.js');
    const hr = read('js', 'hr-page.js');
    const history = read('js', 'hr-team', 'card-history.js');
    assert.doesNotMatch(staff, /\+\$\{details\.lateMinutes\}/);
    assert.doesNotMatch(staff, /Запізнення \$\{details\.lateMinutes\} хв/);
    assert.equal((staff.match(/formatLatenessMinutes\(details\.lateMinutes/g) || []).length, 4);
    assert.doesNotMatch(hr, /[Зз]апізнення \+?\$\{formatTodayDuration/);
    assert.equal((hr.match(/\$\{hrLatenessText\(/g) || []).length, 4);
    assert.match(hr, /function hrLatenessText\(minutes, options = \{\}\) \{\r?\n\s+if \(typeof window\.formatLatenessMinutes === 'function'\) return window\.formatLatenessMinutes\(minutes, options\);/);
    assert.match(history, /запізнення \$\{hrLatenessText\(d\.late_minutes\)\}/);
    for (const page of ['staff.html', 'hr.html']) {
        const html = read(page);
        assert.ok(html.indexOf('js/ui.js') >= 0 && html.indexOf('js/ui.js') < html.indexOf(page === 'staff.html' ? 'js/staff-page.js' : 'js/hr-page.js'),
            `${page} loads ui.js before the page script`);
    }
});