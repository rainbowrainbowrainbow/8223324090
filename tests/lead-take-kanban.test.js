'use strict';

// «Беру» on kanban cards: the same button, handler and route as the list view.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.resolve(__dirname, '..', 'js', 'leads-page.js'), 'utf8');

function slice(start, end) {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a);
    assert.ok(a >= 0 && b > a, `production code exists: ${start}`);
    return source.slice(a, b);
}

function load({ fetchImpl }) {
    const notes = [];
    const calls = [];
    const ctx = {
        escapeHtml: (v) => String(v),
        showNotification: (msg, type) => notes.push([msg, type]),
        loadLeads: async (opts) => { calls.push(['loadLeads', opts]); },
        apiFetch: async (url, opts) => { calls.push(['apiFetch', url, opts]); return fetchImpl(); }
    };
    vm.createContext(ctx);
    // apiFetch is a function declaration in the page; the stub above stands in for it.
    vm.runInContext(slice('const leadTakeInFlight', 'async function apiFetch(url'), ctx);
    return { ctx, notes, calls };
}

function fakeButton() {
    const attrs = {};
    return { disabled: false, attrs, setAttribute(k, v) { attrs[k] = v; } };
}

test('kanban card renders «Беру» only for unassigned, unarchived leads', () => {
    const { ctx } = load({ fetchImpl: async () => ({}) });
    const html = ctx.leadTakeButtonHtml({ id: 7 }, 'Анна', { variant: 'kanban' });
    assert.match(html, /data-lead-take="7"/);
    assert.match(html, /kanban-take-btn/);
    assert.equal(ctx.leadTakeButtonHtml({ id: 7, assigned_to: 3 }, 'Анна', { variant: 'kanban' }), '');
    assert.equal(ctx.leadTakeButtonHtml({ id: 7, archived_at: '2026-01-01' }, 'Анна', { variant: 'kanban' }), '');
    assert.match(ctx.leadTakeButtonHtml({ id: 7 }, 'Анна'), /class="btn-type"/);
});

test('kanban card template and shared click handler use the single take path', () => {
    const card = slice('function renderKanbanCard(l)', 'function renderKanbanStageColumn');
    assert.match(card, /leadTakeButtonHtml\(l, name, \{ variant: 'kanban' \}\)/);
    assert.equal((source.match(/\/take`/g) || []).length, 1, 'one take endpoint call in the page');
    assert.match(source, /closest\?\.\('\[data-lead-take\]'\)/);
});

test('take: loading, taken by me', async () => {
    const { ctx, notes, calls } = load({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true, result: 'taken' }) }) });
    const btn = fakeButton();
    const pending = ctx.takeLeadFromBoard(7, btn);
    assert.equal(btn.disabled, true);
    assert.equal(btn.attrs['aria-busy'], 'true');
    await pending;
    assert.deepEqual(notes, [['Лід ваш', 'success']]);
    assert.equal(calls.filter((c) => c[0] === 'loadLeads').length, 1);
    assert.equal(calls[0][1], '/api/leads/7/take');
});

test('take: taken by someone else shows the winner and refreshes the board', async () => {
    const { ctx, notes, calls } = load({ fetchImpl: async () => ({ ok: false, status: 409, json: async () => ({ success: false, error: 'Уже взяв(ла) Anna' }) }) });
    await ctx.takeLeadFromBoard(7, fakeButton());
    assert.deepEqual(notes, [['Уже взяв(ла) Anna', 'warning']]);
    assert.equal(calls.filter((c) => c[0] === 'loadLeads').length, 1);
});

test('take: network error re-enables the button and reports', async () => {
    const { ctx, notes } = load({ fetchImpl: async () => { throw new Error('offline'); } });
    const btn = fakeButton();
    await ctx.takeLeadFromBoard(7, btn);
    assert.equal(btn.disabled, false);
    assert.deepEqual(notes, [['Не вдалося взяти лід', 'error']]);
});

test('take: a second press while the first is in flight is ignored', async () => {
    let n = 0;
    const { ctx } = load({ fetchImpl: async () => { n++; return { ok: true, status: 200, json: async () => ({ success: true }) }; } });
    await Promise.all([ctx.takeLeadFromBoard(7, fakeButton()), ctx.takeLeadFromBoard(7, fakeButton())]);
    assert.equal(n, 1);
});
