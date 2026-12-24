'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');

function read(file) {
    return fs.readFileSync(path.join(root, file), 'utf8');
}

test('My Day composer CSS isolates impacts layout without task tag styles', () => {
    const css = read('css/pages-profile.css');
    const iconCss = read('css/my-day-impact-icons.css');
    assert.match(css, /\.my-day-composer-classification\s*\{[\s\S]*grid-template-columns:\s*1fr/);
    assert.match(css, /\.my-day-composer-impact-grid\s*\{[\s\S]*display:\s*grid/);
    assert.match(iconCss, /\.my-day-impact-group-grid\s*\{[\s\S]*grid-template-columns/);
    assert.match(iconCss, /\.my-day-impact-group-grid \.my-day-impact-chip\s*\{[\s\S]*display:\s*flex !important/);
    assert.match(iconCss, /\.my-day-impact-group-grid \.my-day-impact-chip\[hidden\]\s*\{[\s\S]*display:\s*none !important/);
    assert.match(iconCss, /\.my-day-impact-group\[hidden\]\s*\{[\s\S]*display:\s*none !important/);
    assert.match(iconCss, /\.my-day-impact-toolbar\s*\{[\s\S]*justify-content:\s*space-between/);
    assert.match(iconCss, /@media \(max-width: 680px\)[\s\S]*repeat\(2, minmax\(0, 1fr\)\)/);
    assert.match(css, /body\.dark-mode \.profile-page\.profile-work-mode \.my-day-composer-classification/);
    assert.doesNotMatch(css, /\.my-day-tag|\.my-day-task-tags|my-day-composer-direction-select/);
});

test('My Day editable impact chips and task editor have compact responsive CSS states', () => {
    const taskUi = read('js/task-ui.js');
    const css = read('css/pages-profile.css');
    const tasksCss = read('css/pages-tasks.css');
    const cabinetCss = read('css/pages-cabinet.css');

    assert.match(css, /\.my-day-task-chip:is\(button\)/);
    assert.match(css, /\.my-day-task-chip:is\(button\)\s*\{[\s\S]*min-height:\s*36px/);
    assert.match(css, /transform:\s*translateY\(-1px\)/);
    assert.match(css, /\.my-day-task-chip-remove/);
    assert.match(css, /\.my-day-task-chip--removable:hover \.my-day-task-chip-remove/);
    assert.match(css, /\.my-day-task-chip--add/);
    assert.match(css, /\.my-day-impact-editor-selected-edit/);
    assert.match(css, /\.my-day-impact-editor-edit-form/);
    assert.match(css, /\.my-day-impact-editor-edit-actions/);
    assert.match(taskUi, /presentation\s*===\s*'dialog'/);
    assert.match(taskUi, /is-\$\{surfaceMode\}/);
    assert.match(tasksCss, /\.task-ui-action-surface\.is-dialog \.task-ui-action-panel\s*\{[\s\S]*width:\s*min\(640px,\s*calc\(100vw - 32px\)\)/);
    assert.match(tasksCss, /\.task-ui-action-surface\.is-dialog \.task-ui-action-panel\s*\{[\s\S]*max-height:\s*min\(82dvh,\s*calc\(100dvh - 32px\)\)/);
    assert.match(tasksCss, /\.task-ui-action-surface\.is-sheet \.task-ui-action-panel\s*\{[\s\S]*max-height:\s*min\(92dvh/);
    assert.match(css, /\.task-ui-action-surface--my-day-impacts\.is-dialog \.task-ui-action-panel/);
    assert.match(css, /\.task-ui-action-surface--my-day-impacts \.task-ui-action-body\s*\{[\s\S]*overflow-x:\s*hidden[\s\S]*overflow-y:\s*auto/);
    assert.match(css, /\.my-day-impact-editor\s*\{[\s\S]*min-width:\s*0[\s\S]*width:\s*100%/);
    assert.match(css, /\.my-day-impact-editor-search\s*\{[\s\S]*position:\s*sticky/);
    assert.match(css, /\.my-day-impact-editor-actions\s*\{[\s\S]*position:\s*sticky[\s\S]*bottom:\s*0/);
    assert.match(css, /\.my-day-impact-editor-catalog\s*\{[\s\S]*overflow:\s*visible/);
    assert.match(css, /\.my-day-impact-editor-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*260px\),\s*1fr\)\)/);
    assert.doesNotMatch(css, /\.my-day-impact-editor-catalog\s*\{[\s\S]*max-height:\s*min\(320px,\s*45dvh\)/);
    assert.match(css, /body\.dark-mode \.task-ui-action-surface--my-day-impacts \.my-day-impact-editor-option/);
    assert.match(css, /html\[data-theme="dark"\] \.task-ui-action-surface--my-day-impacts \.my-day-impact-editor-option\.is-selected/);
    assert.match(css, /body\.dark-mode \.task-ui-action-surface--my-day-impacts \.my-day-impact-editor-actions/);
    assert.match(css, /\.my-day-task-impact-chips\.is-classification-pending/);
    assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
    assert.doesNotMatch(cabinetCss, /\.cabinet-overdue-triage-row/);
});

test('My Day cards preserve completion and omit manual impact controls', () => {
    const profile = read('js/profile-page.js');
    assert.doesNotMatch(profile, /remove-impact|openTaskEditor|renderTaskBadges|saveTaskClassification/);
    assert.match(profile, /data-cabinet-task-action="done"/);
    assert.doesNotMatch(profile, /data-cabinet-completion-blocked="subtasks"/);
});

test('Park cards use separate facts and actions, without the legacy time UI', () => {
    const profile = read('js/profile-my-day.js');
    const html = read('profile.html');
    assert.match(profile, /park-task-facts/);
    assert.match(profile, /park-task-actions/);
    assert.match(profile, /<details class="park-task-menu">/);
    assert.match(profile, /control\('open'[\s\S]*control\('done',[\s\S]*Виконати/);
    assert.match(profile, /control\('reschedule-date'[\s\S]*control\('edit'/);
    assert.doesNotMatch(profile, /time-menu|timer-start|time-entries/);
    assert.doesNotMatch(html, /js\/my-day-time-tracking\.js/);
});

test('Profile My Day retires the global card view switch and keeps individual details helpers', () => {
    const profile = read('js/profile-page.js');
    const css = read('css/pages-cabinet.css');

    assert.doesNotMatch(profile, /my-day-card-view|cabinetMyDayViewMode|data-cabinet-my-day-view-mode/);
    assert.match(profile, /data-cabinet-task-action="toggle-my-day-details"/);
    assert.match(profile, /function renderCabinetMyDayDetailToggle\(taskIdAttr = '', expanded = false/);
    assert.match(profile, /aria-expanded="\$\{expanded \? 'true' : 'false'\}"/);
    assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/);
});
