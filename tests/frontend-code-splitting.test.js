const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const { APP_VERSION, renderVersionedHtml } = require('../middleware/versionedHtml');

function readRepoFile(...parts) {
    return fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
}

test('only /staff loads the schedule modules; HR sends people there', () => {
    const hrHtml = readRepoFile('hr.html');
    const staffHtml = renderVersionedHtml(readRepoFile('staff.html'));

    assert.ok(staffHtml.includes(`js/staff-schedule-shell.js?v=${APP_VERSION}`));
    assert.ok(staffHtml.includes(`js/staff-page.js?v=${APP_VERSION}`));
    assert.doesNotMatch(hrHtml, /js\/staff-(?:schedule-(?:shell|loader)|page)\.js|id="tab-schedule"|id="shiftModal"/);
    assert.equal(fs.existsSync(path.join(ROOT, 'js', 'staff-schedule-loader.js')), false);
});
