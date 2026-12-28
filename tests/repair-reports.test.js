'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { dailyText, weeklyText } = require('../services/repairReports');

const item = (id, extra = {}) => ({ id, title: `Поломка ${id}`, owner: 'Ірина', days: id, overdue: false, ...extra });
const list = (open, held = 0) => ({ open, held: [], summary: { open: open.length, overdue: open.filter(one => one.overdue).length, held } });

test('the daily report starts with overdue repairs and warns about an open round', () => {
    const text = dailyText({ repairs: list([item(1, { overdue: true }), item(2), item(5, { owner: null }), item(11), item(21), item(0)]), roundOpen: true });
    assert.match(text, /обхід ще не завершено/);
    assert.ok(text.indexOf('Прострочені: 1') < text.indexOf('Ще не полагоджено: 5'));
    for (const line of ['Поломка 1 — Ірина, 1 день', 'Поломка 2 — Ірина, 2 дні', 'Поломка 5 — без відповідального, 5 днів',
        'Поломка 11 — Ірина, 11 днів', 'Поломка 21 — Ірина, 21 день', 'Поломка 0 — Ірина, сьогодні']) assert.ok(text.includes(line), line);
    assert.doesNotMatch(dailyText({ repairs: list([item(1)]), roundOpen: false }), /обхід|Прострочені/);
});

test('the Monday report always has its parts', () => {
    const quiet = weeklyText({ repairs: list([]), fixed: [] });
    assert.match(quiet, /Полагоджено: нічого/);
    assert.match(quiet, /Відкритих ремонтів немає/);
    const busy = weeklyText({ repairs: list([item(3)], 2), fixed: [{ title: 'Лампа', owner: 'Олег' }] });
    assert.match(busy, /Полагоджено: 1\n• Лампа — Олег/);
    assert.match(busy, /Відкладено або скасовано: 2/);
});

test('a long list fits into one Telegram message', () => {
    const many = Array.from({ length: 200 }, (_, id) => item(id, { title: 'х'.repeat(500), overdue: id < 100 }));
    const text = weeklyText({ repairs: list(many), fixed: many });
    assert.ok(text.length < 4096, String(text.length));
    assert.match(text, /…і ще 88/);
});
