'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const TEXT = '<b data-probe>Тест & "лапки" \'апостроф\'</b>';

function panel(t, alert) {
    const dom = new JSDOM('<!doctype html><main></main>', { url: 'https://eventgenix.test/', runScripts: 'dangerously' });
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    // The same behaviour as the shared helper in js/ui.js, which every page with the bell loads.
    dom.window.escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/alerts.js'), 'utf8'), context);
    const main = dom.window.document.querySelector('main');
    main.innerHTML = dom.window._renderAlertItem(alert, false);
    return { window: dom.window, main };
}

test('notification texts are shown exactly as typed', (t) => {
    const { main } = panel(t, { id: 'custom', level: 'info', icon: TEXT, title: TEXT, message: TEXT, link: '/tasks', action: { label: TEXT } });
    assert.equal(main.querySelector('[data-probe]'), null);
    for (const selector of ['.ap-icon', '.ap-item-title', '.ap-item-desc', '.ap-act-primary']) {
        assert.equal(main.querySelector(selector).textContent, TEXT, selector);
    }
});

test('channel notifications show their button label as typed', (t) => {
    const { main } = panel(t, { id: 'omni_1', title: 'Канал', link: '/omni', action: { label: TEXT } });
    assert.equal(main.querySelector('.ap-act-primary').textContent, TEXT);
});

test('buttons receive the exact id and link of the notification', (t) => {
    for (const mark of ["'", '"', '&#39;', '\\', "\\'", '<>', '&amp;']) {
        const id = `stock_Сік ${mark} 1л`;
        const link = `/warehouse?q=${mark}`;
        const { window, main } = panel(t, { id, title: 'Мало', link });
        const calls = [];
        window._quickAction = (...args) => calls.push(args);
        window._goAlert = (...args) => calls.push(args);
        window._dismissAlert = (...args) => calls.push(args);
        main.querySelector('.ap-act-primary').click();
        main.querySelector('.ap-item-main').click();
        main.querySelector('.ap-dismiss').click();
        assert.deepEqual(calls, [[id, 'order'], [link, id], [id]], mark);
    }
});
