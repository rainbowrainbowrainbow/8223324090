const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'hr-page.js'), 'utf8').replace(/\r\n/g, '\n');

function extract(start) {
    const from = source.indexOf(start);
    assert.notEqual(from, -1, `missing ${start}`);
    return source.slice(from, source.indexOf('\n}\n', from) + 3);
}

function hr({ hash = '', search = '', allowed = ['today', 'schedule'], page = true } = {}) {
    const went = [];
    const location = { hash, search, replace: href => went.push(['replace', href]), set href(value) { went.push(['open', value]); } };
    const api = new Function('window', 'document', 'allowed', 'canAccessPage', `
        ${source.match(/^const HR_TAB_ALIASES = \{[\s\S]*?\n\};/m)[0]}
        const requestedHrTarget = () => window.location.hash.slice(1) || 'today';
        const canViewHrTab = tab => allowed.includes(tab);
        const firstAllowedHrTab = () => allowed.find(tab => tab !== 'schedule') || null;
        const canUseHrCapability = () => allowed.includes('schedule');
        let pendingPeopleBucket = null;
        ${source.match(/^const STAFF_SCHEDULE_LINK_PARAMS = .*$/m)[0]}
        ${extract('function staffScheduleHref(')}
        ${extract('function loadHrScheduleModule(')}
        ${extract('function resolveHrTabTarget(')}
        ${extract('function getInitialHrTab(')}
        ${extract('async function activateHrTab(').split('    target = resolved.tab;')[0]} return resolved.tab; }
        return { getInitialHrTab, activateHrTab };`)({ location }, { getElementById: () => ({}) }, allowed, () => page);
    return { ...api, went };
}

test('an old schedule link opens /staff with the chosen person and date and leaves the HR query behind', () => {
    const page = hr({ hash: '#schedule', search: '?scheduleStaff=7&scheduleDate=2026-12-24&tab=x&returnTo=%2Fhr' });
    assert.equal(page.getInitialHrTab(), null, 'no HR tab is loaded while the browser leaves');
    assert.deepEqual(page.went, [['replace', '/staff?scheduleStaff=7&scheduleDate=2026-12-24']]);
});

test('the old leaves address and the «Графік» tab lead to the same place', async () => {
    const leaves = hr({ hash: '#leaves' });
    leaves.getInitialHrTab();
    assert.deepEqual(leaves.went, [['replace', '/staff']]);
    const tab = hr();
    await tab.activateHrTab('schedule');
    assert.deepEqual(tab.went, [['open', '/staff']]);
});

test('a role that sees only the schedule in HR lands on /staff; a role without any access goes nowhere', () => {
    const scheduleOnly = hr({ allowed: ['schedule'] });
    scheduleOnly.getInitialHrTab();
    assert.deepEqual(scheduleOnly.went, [['replace', '/staff']]);
    const none = hr({ allowed: [] });
    assert.equal(none.getInitialHrTab(), null);
    assert.deepEqual(none.went, []);
});

test('without access to /hr the shared page guard is the only redirect', () => {
    const denied = hr({ hash: '#checklists', allowed: ['schedule'], page: false });
    assert.equal(denied.getInitialHrTab(), null);
    assert.deepEqual(denied.went, []);
});

test('a leaving page loads no HR tab, and the staff card still finds its schedule refresh', () => {
    assert.match(source, /if \(initialTab\) await activateHrTab\(initialTab/);
    assert.match(extract('async function syncHrLocationState('), /if \(!tab\) return;/);
    const cardSave = fs.readFileSync(path.join(__dirname, '..', 'js', 'hr-team', 'card-save.js'), 'utf8');
    assert.match(cardSave, /refreshHrStaffScheduleAfterWorkSave\(/);
    assert.match(source, /^async function refreshHrStaffScheduleAfterWorkSave\(/m);
});
