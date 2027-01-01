'use strict';

// Sheets of the printed catalogs: what stays on its page and what has to be printed again.
// Spec: docs/specs/auto-catalogs-print.md
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    adjustSheets, buildSheets, changeText, planCatalog, sheetSignature, statusText, taskDescription, taskTitle
} = require('../services/catalogSheets');

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2099-12-07T12:00:00+02:00');
const item = (id, extra = {}) => ({ id, name: `Страва ${id}`, priceLabel: '100 ₴', meta: ['200 г'], image: `/images/${id}.jpg`, ...extra });
const items = (prefix, count, extra) => Array.from({ length: count }, (_, index) => item(`${prefix}${index + 1}`, extra));
const group = (title, list, extra = {}) => ({ title, categoryKey: title, items: list, ...extra });
const catalog = (id, groups, extra = {}) => ({
    id, title: 'Меню', subtitle: 'Кухня парку', company: { name: 'Парк', address: 'Київ', phone: '000' }, groups, ...extra
});
const clone = value => JSON.parse(JSON.stringify(value));
const folder = (sheets, confirmedAt = '2099-12-01T10:00:00Z') => sheets.map(sheet => ({ no: sheet.no, signature: sheetSignature(sheet), content: clone(sheet), confirmedAt }));
const numbers = sheets => sheets.map(sheet => sheet.no);
const idsOf = sheet => sheet.blocks.flatMap(block => block.items.map(entry => entry.id));
const plan = (live, printed, options = {}) => planCatalog(live, { Рецепція: folder(printed) }, { now: NOW, ...options });
const menu = () => catalog('menu', [
    group('Піца', items('p', 7)), group('Супи', items('s', 2)), group('Салати', items('c', 4)),
    group('Напої', items('d', 30, { image: null }))
]);

test('the first layout gives photo sections big pages and lists without photos dense ones', () => {
    const sheets = buildSheets(menu());
    assert.deepEqual(numbers(sheets), ['1', '2', '3', '4']);
    assert.deepEqual(sheets.map(sheet => sheet.kind), ['cover', 'gallery', 'blocks', 'dense']);
    assert.equal(sheets[2].title, 'Супи і Салати');
    assert.equal(sheets.flatMap(idsOf).length, 43, 'every position is on exactly one page');
    assert.ok(sheets[0].pictures.length <= 4);
    const programs = buildSheets(catalog('programs', [group('Шоу', items('a', 12)), group('Квести', items('b', 12))]));
    assert.ok(programs.slice(1).every(sheet => sheet.kind === 'prices'));
    assert.ok(programs.slice(1).every(sheet => idsOf(sheet).length >= 2));
    assert.equal(programs.flatMap(idsOf).length, 24);
});

test('a second run over the same data keeps every page as it is', () => {
    for (const live of [menu(), catalog('pinata', [group('Піньяти', items('x', 20))]), catalog('programs', [group('Шоу', items('a', 40))])]) {
        const sheets = buildSheets(live);
        assert.deepEqual(adjustSheets(live, sheets).map(sheetSignature), sheets.map(sheetSignature));
        assert.equal(plan(live, sheets).status, 'current');
    }
});

test('one price makes one page stale and names both prices', () => {
    const printed = buildSheets(menu());
    const live = menu();
    live.groups[1].items[0].priceLabel = '120 ₴';
    const result = plan(live, printed);
    assert.deepEqual([result.status, result.print, result.remove], ['stale', ['3'], []]);
    assert.equal(statusText(result), 'Застаріла сторінка 3');
    assert.equal(changeText(result.changes[0].changes[0]), 'Страва s1: було 100 ₴, стало 120 ₴');
    assert.equal(taskTitle('Меню', result), 'Передрукувати сторінку 3: Меню');
    assert.match(taskDescription(result), /Стор\. 3: Страва s1: було 100 ₴, стало 120 ₴[\s\S]*Де замінити: Рецепція/);
    assert.equal(plan(menu(), printed).status, 'current', 'the old price came back');
});

test('a text that the page does not print asks for nothing', () => {
    const printed = buildSheets(menu());
    const live = menu();
    live.groups[0].items[0].description = 'Опис, якого біля фото немає';
    live.groups[0].items[0].internalNote = 'x';
    assert.equal(plan(live, printed).status, 'current');
});

test('a new position takes free room and does not move the next pages', () => {
    const printed = buildSheets(menu());
    const live = menu();
    live.groups[0].items.splice(2, 0, item('p-new'));
    const result = plan(live, printed);
    assert.deepEqual(result.print, ['2']);
    assert.deepEqual(numbers(result.sheets), ['1', '2', '3', '4']);
    assert.equal(idsOf(result.sheets[1])[2], 'p-new');
});

test('a full page gets a lettered neighbour instead of shifting the folder', () => {
    const live = catalog('pinata', [group('Піньяти', items('x', 12)), group('Сервіс', items('y', 3), { layout: 'prices' })]);
    const printed = buildSheets(live);
    live.groups[0].items.push(item('x-new'));
    const result = plan(live, printed);
    assert.deepEqual(numbers(result.sheets), ['1', '2', '3', '3а', '4']);
    assert.deepEqual([result.status, result.print], ['stale', ['3а']]);
    assert.equal(statusText(result), 'Додалась сторінка 3а');
    assert.equal(taskTitle('Піньяти', result), 'Надрукувати нову сторінку 3а: Піньяти');
    const again = plan(live, result.sheets);
    assert.equal(again.status, 'current');
    live.groups[0].items.pop();
    const shrunk = plan(live, result.sheets);
    assert.deepEqual([shrunk.print, shrunk.remove], [[], ['3а']]);
    assert.equal(taskTitle('Піньяти', shrunk), 'Вийняти сторінку 3а: Піньяти');
});

test('a new section goes to the end and a renamed one keeps its page', () => {
    const printed = buildSheets(menu());
    const live = menu();
    live.groups.splice(1, 0, group('Сніданки', items('b', 3)));
    const added = plan(live, printed);
    assert.deepEqual(added.print, ['5']);
    const renamed = menu();
    renamed.groups[0].title = 'Піца на дровах';
    const result = plan(renamed, printed);
    assert.deepEqual(result.print, ['2']);
    assert.deepEqual(result.changes[0].changes.map(change => change.type), ['section']);
});

test('a dish out of stock stays on paper for a week', () => {
    const printed = buildSheets(menu());
    const live = menu();
    const [gone] = live.groups[2].items.splice(1, 1);
    live.absentIds = [gone.id];
    const since = days => ({ absentSince: { [gone.id]: new Date(NOW - days * DAY_MS).toISOString() } });
    assert.equal(plan(live, printed).status, 'current');
    assert.equal(plan(live, printed, since(6.9)).status, 'current');
    const late = plan(live, printed, since(7));
    assert.deepEqual(late.print, ['3']);
    assert.equal(changeText(late.changes[0].changes[0]), 'Страва c2: більше немає');
    live.absentIds = [];
    assert.deepEqual(plan(live, printed).print, ['3'], 'a deleted dish leaves at once');
});

test('a revaluation becomes one full reprint', () => {
    const live = catalog('cakes', [group('Торти', items('t', 54))]);
    const printed = buildSheets(live);
    assert.equal(printed.length, 7);
    const change = count => {
        const next = clone(live);
        for (let page = 0; page < count; page++) next.groups[0].items[page * 9].priceLabel = '900 ₴';
        return plan(next, printed);
    };
    assert.deepEqual(change(2).print, ['2', '3']);
    const full = change(3);
    assert.deepEqual([full.status, full.print], ['full', ['1', '2', '3', '4', '5', '6', '7']]);
    assert.equal(taskTitle('Торти', full), 'Передрукувати весь каталог «Торти»');
    assert.equal(statusText(full), 'Потрібен повний передрук');
});

test('a small catalog asks for a full reprint only when every page is stale', () => {
    const live = catalog('cakes', [group('Торти', items('t', 18))]);
    const printed = buildSheets(live);
    live.groups[0].items[0].priceLabel = '1 ₴';
    assert.equal(plan(live, printed).status, 'stale');
    live.groups[0].items[9].priceLabel = '1 ₴';
    assert.equal(plan(live, printed).status, 'full');
});

test('two folders live on their own and a place without a folder does not disturb', () => {
    const live = menu();
    const old = buildSheets(live);
    live.groups[1].items[0].priceLabel = '120 ₴';
    const fresh = adjustSheets(live, old);
    const result = planCatalog(live, { Рецепція: folder(fresh, '2099-12-05T10:00:00Z'), Кафе: folder(old) }, { now: NOW });
    assert.deepEqual([result.status, result.print], ['stale', ['3']]);
    assert.deepEqual(result.places.map(entry => entry.print), [[], ['3']]);
    assert.match(taskDescription(result), /^У папці лежить стара версія сторінок\.[\s\S]*Де замінити: Кафе\./);
    const single = planCatalog(live, { Рецепція: folder(fresh), Кафе: [] }, { now: NOW });
    assert.equal(single.status, 'current');
    assert.deepEqual([single.places[1].never, single.places[1].print.length], [true, fresh.length]);
    assert.equal(planCatalog(live, { Рецепція: [], Кафе: [] }, { now: NOW }).status, 'never');
});

test('other company data change only the cover', () => {
    const printed = buildSheets(menu());
    const live = menu();
    live.company.phone = '111';
    const result = plan(live, printed);
    assert.deepEqual(result.print, ['1']);
    assert.equal(changeText(result.changes[0].changes[0]), 'інші дані на обкладинці');
    live.company.phone = '000';
    live.groups[0].items[0].image = '/images/other.jpg';
    assert.deepEqual(plan(live, printed).print, ['2'], 'the picture on the cover stays as printed');
});
