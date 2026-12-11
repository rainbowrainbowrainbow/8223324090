'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function loadCard() {
    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
    const sandbox = { console, escapeHtml, document: null, matchMedia: () => ({ matches: false }) };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'profile-my-day.js'), 'utf8'), sandbox);
    return sandbox.ProfileMyDay.renderCard;
}

const base = { id: 7, title: 'Оновити прайс', status: 'todo', priority: 'normal', mode: 'personal', modeLabel: 'Особиста', dueState: 'today', role: 'executor' };

test('a multi-day card shows both dates and the day of its period', () => {
    const html = loadCard()({ ...base, due: '2026-12-11', period: { start: '2026-12-08', end: '2026-12-15', today: '2026-12-11' } });
    assert.match(html, /park-task-card--period is-period-running/);
    assert.match(html, /<small>з<\/small> <time datetime="2026-12-08">08\.12<\/time>/);
    assert.match(html, /<small>по<\/small> <time datetime="2026-12-15">15\.12\.2026<\/time>/);
    assert.match(html, /День 4 з 8/);
});

test('the period card names its last day, its start and its end', () => {
    const render = loadCard();
    assert.match(render({ ...base, period: { start: '2026-12-05', end: '2026-12-11', today: '2026-12-11' } }), /is-period-last[\s\S]*Останній день/);
    assert.match(render({ ...base, period: { start: '2026-12-14', end: '2026-12-20', today: '2026-12-11' } }), /is-period-upcoming[\s\S]*Почнеться 14\.12/);
    assert.match(render({ ...base, period: { start: '2026-12-03', end: '2026-12-09', today: '2026-12-11' } }), /is-period-ended[\s\S]*Період минув/);
});

test('a one-day task keeps the ordinary date and no period marking', () => {
    const html = loadCard()({ ...base, due: '2026-12-11', time: '20:00', period: null });
    assert.doesNotMatch(html, /park-task-card--period|park-task-period/);
    assert.match(html, /11\.12\.2026/);
});

test('My Day sinks multi-day tasks below single-day work until their last day', () => {
    const source = fs.readFileSync(path.join(ROOT, 'js', 'profile-page.js'), 'utf8');
    assert.match(source, /function cabinetTaskIsRelaxedPeriod\(task, today = cabinetDateKeyOffset\(0\)\) \{\s*return cabinetTaskIsMultiDay\(task\) && window\.TaskUiShared\.taskActiveUntil\(task\) > today;/);
    assert.match(source, /visible\.sort\(\(a, b\) => cabinetTaskIsRelaxedPeriod\(a, relaxedOn\) - cabinetTaskIsRelaxedPeriod\(b, relaxedOn\)\)/);
    assert.doesNotMatch(source, /park-task-list-zigzag/);
});
