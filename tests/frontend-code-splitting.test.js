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

test('every stylesheet a page asks for carries a release mark, so a week-old copy is never reused', () => {
    // Browsers keep CSS for seven days by its address. A marked page tag is not enough when the
    // stylesheet it loads imports another one without a mark.
    const stale = [];
    const follow = file => {
        for (const [, ref] of readRepoFile(file).matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/g)) {
            if (/^(?:https?:)?\/\//.test(ref)) continue;
            const [name, query] = ref.split('?');
            if (query !== `v=${APP_VERSION}`) stale.push(`${file} -> ${ref}`);
            follow(path.posix.join(path.posix.dirname(file), name));
        }
    };
    const entries = new Set();
    for (const page of fs.readdirSync(ROOT).filter(name => name.endsWith('.html'))) {
        for (const [, ref] of readRepoFile(page).matchAll(/<link\b[^>]*href=["']\/?(css\/[^"']+)["']/g)) {
            if (!ref.includes('?v=')) stale.push(`${page} -> ${ref}`);
            entries.add(ref.split('?')[0]);
        }
    }
    entries.forEach(follow);
    assert.ok(entries.size > 30);
    assert.deepEqual(stale, []);
});
