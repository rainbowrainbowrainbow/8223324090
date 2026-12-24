'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const DAY_LABEL = '\u0414\u0435\u043d\u044c';
const HABITS_LABEL = '\u0417\u0432\u0438\u0447\u043a\u0438';
const CONTRIBUTION_LABEL = '\u0412\u043d\u0435\u0441\u043e\u043a';


test('Profile Settings no longer renders My Day management forms', () => {
    const profile = read('js/profile-page.js');
    const start = profile.indexOf('function renderProfileSettingsTab()');
    const end = profile.indexOf('function renderProfileSecurityPanel()', start);
    const settingsRenderer = profile.slice(start, end);
    assert.doesNotMatch(settingsRenderer, /MyDayClassification\?\.renderSettings/);
    assert.doesNotMatch(settingsRenderer, /MyDayHabits\?\.renderSettings/);
    assert.match(settingsRenderer, /renderProfileSecurityPanel\(\)/);
});

test('My Day life system has scoped dark theme surfaces and controls', () => {
    const css = read('css/pages-profile.css');
    assert.match(css, /body\.dark-mode \.profile-page\.profile-work-mode,\s*html\[data-theme="dark"\] body \.profile-page\.profile-work-mode/);
    assert.match(css, /body\.dark-mode \.profile-page\.profile-work-mode \.my-day-life-tabs,\s*html\[data-theme="dark"\] body \.profile-page\.profile-work-mode \.my-day-life-tabs/);
    assert.match(css, /\.my-day-life-tabs button:focus-visible/);
    assert.match(css, /\.my-day-life-tabs button\.is-active/);
    assert.match(css, /\.my-day-contribution-range input[\s\S]*color-scheme:\s*dark/);
    assert.match(css, /::-webkit-calendar-picker-indicator/);
    assert.match(css, /\.my-day-habit-card[\s\S]*\.my-day-contribution-section[\s\S]*background-color:\s*rgba\(30, 41, 59, 0\.84\)/);
    assert.match(css, /\.my-day-contribution-table th[\s\S]*border-top-color/);
    assert.match(css, /--my-day-life-danger:\s*#FCA5A5/);
    assert.match(css, /\.profile-empty-professional\.is-error[\s\S]*color:\s*var\(--my-day-life-danger\)/);
});

test('My Day setup redesign keeps mobile, dark mode, and archive UI contracts', () => {
    const css = read('css/pages-profile.css');
    assert.match(css, /\/\* My Day setup redesign \*\//);
    assert.match(css, /@media \(max-width: 760px\)/);
    assert.match(css, /min-height:\s*40px/);
    assert.match(css, /overflow-x:\s*hidden/);
    assert.match(css, /body\.dark-mode \.profile-page\.profile-work-mode \.my-day-taxonomy-card\.my-day-setup-card/);
    assert.match(css, /html\[data-theme="dark"\] body \.profile-page\.profile-work-mode \.my-day-habit-editor/);
    assert.match(css, /\.my-day-setup-primary:focus-visible/);
});
test('read-only My Day smoke covers modes, text integrity, dark contrast, and overflow', () => {
    const smoke = read('scripts/live-my-day-smoke.js');
    const expectedLabels = "assert.deepEqual(labels, ['" + DAY_LABEL + "', '" + HABITS_LABEL + "', '" + CONTRIBUTION_LABEL + "']";
    assert.match(smoke, /function assertMyDayLifeModes/);
    assert.ok(smoke.includes(expectedLabels));
    assert.match(smoke, /'\\uFFFD'/);
    assert.match(smoke, /data-my-day-life-mode="\$\{mode\.key\}"/);
    assert.match(smoke, /assertNoHorizontalOverflow\(page, `\$\{label\}: \$\{mode\.name\}`\)/);
    assert.match(smoke, /function assertDarkMyDayLifeTabs/);
    assert.match(smoke, /contrastRatio/);
    assert.match(smoke, /active tab contrast/);
    assert.match(smoke, /#myDayHabitsPanel/);
    assert.match(smoke, /#myDayContributionPanel/);
});
