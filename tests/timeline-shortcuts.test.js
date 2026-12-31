'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');

function scene(t, week = false) {
    const cards = ['17:15', '17:00', '17:30'].map((time, i) =>
        `<div tabindex="0" data-short-time="${time}" data-short-code="П &lt;${i}&gt;" data-short-room="Зала"
          aria-label="Піньята ${time}" class="${i === 2 ? 'status-hidden' : ''}"></div>`).join('');
    const grid = `<div id="grid">${cards}</div>`;
    const dom = new JSDOM(`<body class="timeline-mode-park">${week
        ? '<div class="day-section"><div class="day-section-header"></div>' + grid + '</div>'
        : grid}</body>`, { runScripts: 'outside-only' });
    const w = dom.window;
    t.after(() => w.close());
    w.HTMLCanvasElement.prototype.getContext = () => null;
    w.HTMLElement.prototype.scrollIntoView = () => {};
    w.eval(fs.readFileSync(path.join(__dirname, '..', 'js/timeline-cards.js'), 'utf8'));
    const doc = w.document;
    const sync = () => w.TimelineCards.syncShortcuts(doc.querySelector('#grid'));
    return { doc, sync, w };
}

for (const week of [false, true]) {
    test(`${week ? 'week' : 'day'} shortcuts sort, follow filters and activate only their own original control`, t => {
        const { doc, sync, w } = scene(t, week);
        const cards = [...doc.querySelectorAll('[data-short-time]')];
        const activated = [];
        cards.forEach(card => card.addEventListener('click', () => activated.push(card)));
        sync();
        sync();
        const buttons = [...doc.querySelectorAll('.timeline-shortcuts button')];
        assert.deepEqual(buttons.map(el => el.getAttribute('aria-label')), ['Піньята 17:00', 'Піньята 17:15']);
        assert.ok(buttons[1].textContent.includes('П <0> · Зала'));
        buttons[1].focus();
        assert.equal(doc.querySelector('.timeline-short-hint').textContent, 'Піньята 17:15');
        doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
        assert.equal(doc.querySelector('.timeline-short-hint'), null);
        buttons[1].click();
        assert.deepEqual(activated, [cards[0]]);
        assert.equal(doc.activeElement, cards[0]);
        cards.forEach(card => card.classList.add('status-hidden'));
        sync();
        assert.equal(doc.querySelector('.timeline-shortcuts'), null);
    });
}

test('education keeps its existing time controls', t => {
    const { doc, sync } = scene(t);
    doc.body.className = 'timeline-mode-education';
    sync();
    assert.equal(doc.querySelector('.timeline-shortcuts'), null);
});
