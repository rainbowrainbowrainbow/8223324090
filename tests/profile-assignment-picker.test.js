'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'profile-page.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = name => source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('a late people reply does not replace the button under the pointer', async t => {
    const dom = new JSDOM(`<form><select id="cabinetTaskMode"><option value="work" selected></select>
        <details data-cabinet-assignment><summary></summary><label><input type="search"></label>
        <div data-assignment-results></div><p role="status"></p>
        <div data-assignment-shift hidden><input><select></select><button></button><button data-assignment-retry></button></div>
        <button data-assignment-manual></button><button data-assignment-shift-mode></button>
        <button data-assignment-people-mode></button><button data-assignment-more></button></details></form>`, { runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const { window } = dom;
    const { document } = window;
    const replies = [];
    Object.assign(window, {
        cabinetAssignmentPickers: new Map(), cabinetLeadCollaboration: null, cabinetCreateAssignment: null,
        AppState: { currentUser: { id: 1, name: 'Тест' } }, currentUserId: 1,
        cabinetHrReminderScope: () => 'event_genix', syncCabinetTaskPeriod() {},
        readCabinetOwner: form => window.cabinetAssignmentPickers.get(form)?.ownerId ?? 1,
        readCabinetCreateCoAssignees: form => {
            const state = window.cabinetAssignmentPickers.get(form);
            return [...state.selected.keys()].filter(id => id !== state.ownerId);
        },
        TaskUiShared: { taskParticipantLabels: people => new Map(people), taskPersonLabel: person => person.label },
        apiGetScopedJson: url => url === '/tasks/permissions'
            ? Promise.resolve({ permissions: { canAssignAnyone: true } })
            : new Promise((resolve, reject) => replies.push({ resolve, reject }))
    });
    window.eval(cut('bindCabinetAssignmentPicker'));
    const form = document.querySelector('form');
    window.bindCabinetAssignmentPicker(form);
    const state = window.cabinetAssignmentPickers.get(form);
    state.selected = new Map([[2, 'Колега'], [1, 'Я']]);
    state.ownerId = 2;
    state.implicitSelf = false;
    const search = form.querySelector('input[type="search"]');
    const owner = () => form.querySelector('[aria-label="Зробити відповідальним: Я"]');
    const pointer = type => owner().dispatchEvent(new window.MouseEvent(type, { bubbles: true }));

    for (const failed of [false, true]) {
        state.ownerId = 2;
        search.dispatchEvent(new window.Event('input'));
        await wait(250);
        assert.equal(replies.length, 1);
        const pressed = owner();
        pointer('pointerdown');
        if (failed) replies.pop().reject(new Error('offline'));
        else replies.pop().resolve({ users: [{ id: 3, label: 'Новий' }] });
        await wait(80);
        assert.equal(owner(), pressed, 'the pressed button stays in place');
        pointer('pointerup');
        pressed.click();
        assert.equal(state.ownerId, 1);
        await wait(100);
        assert.equal(Boolean(form.querySelector('[data-assignment-user="3"]')), !failed, 'the reply is shown after the release');
        assert.match(form.querySelector('summary').textContent, /^Кому · Відповідальний: Я/);
        assert.equal(form.querySelector('[role="status"]').textContent.startsWith('Не вдалося'), failed);
    }
});
