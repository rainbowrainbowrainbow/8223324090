'use strict';

// What CRM reads from a message about a shortage and what the chat says back. The running app: tests/integration/supplier-chat.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { leftIn, wordsOf } = require('../services/suppliers/messageHint');
const { lineOf } = require('../services/suppliers/chatCard');

test('only a number that the message calls the rest is taken as the count', () => {
    for (const [text, count] of [
        ['Закінчуються капці, залишилось 100 шт', 100], ['капців лишилося всього 12 пар', 12], ['100 шт залишилось капців', 100], ['Осталось 30 тапок', 30], ['Замовте 40, а залишилось 7', 7], ['ЗАЛИШИЛОСЬ: 15', 15],
        ['Залишилось мало, купіть 200', null], ['Залишилось купити 200', null], ['лишилось докупити 10 упаковок', null], ['купіть 40 залишилось мало', null], ['Залишилось 2,5 кг борошна', null],
        ['Лишилось до 14:30', null], ['залишилось до 14 числа', null], ['Капці 25-30 закінчились', null], ['залишилось 50% запасу', null], ['', null],
        ['залишилось 1 000 шт', null], ['1 000 шт залишилось', null], ['на 15 січня лишилось мало', null], ['залишилось 50 грн', null], ['Залишилось 3 дні до свята, капців немає', null], ['лишилось на 40 дітей', null], ['залишилось 5 тис. серветок', null],
        ['Залишилось 5 липучок', 5], ['залишилось 10 червоних кульок', 10], ['100 шт по 50 грн залишилось', null], ['залишилось 100 шт по 50 грн', 100]
    ]) assert.equal(leftIn(text), count, text);
    assert.deepEqual(wordsOf('Капці, капці й ще 3 шт!'), ['капці']);
    for (const written of ['📷 Фото', '📷 5 фото', '🎬 Відео', 'Голосове повідомлення (12 с)']) assert.deepEqual(wordsOf(written), [], written + ': the chat wrote it, «Фотопапір» is not meant');
    assert.deepEqual(wordsOf('Фото полиці: капців немає'), ['фото', 'полиці', 'капців', 'немає']);
    assert.equal(wordsOf(Array.from({ length: 90 }, (_, index) => 'слово' + 'а'.repeat(index)).join(' ')).length, 40);
});

test('the line of the chat: a short state for everybody, a late delivery is said', () => {
    const line = (status, state, expectedOn = null, kind = 'goods') => lineOf({ status, kind, purchase: state && { state, expectedOn } }, '2031-05-12');
    for (const [args, state, text] of [
        [['open'], 'open', 'Записано, шукаємо постачальника'], [['open', 'cancelled'], 'open', 'Записано, шукаємо постачальника'], [['open', null, null, 'service'], 'open', 'Записано, шукаємо виконавця'],
        [['open', 'draft'], 'open', 'Готуємо закупівлю'], [['open', 'rejected'], 'open', 'Готуємо закупівлю'], [['open', 'waiting'], 'open', 'Закупівля чекає погодження'], [['open', 'approved'], 'open', 'Погоджено, замовляємо'],
        [['open', 'ordered', '2031-05-14'], 'open', 'Замовлено, чекаємо 14 травня'], [['open', 'ordered', '2031-05-10'], 'open', 'Замовлено, мало бути 10 травня'], [['open', 'ordered', 'колись'], 'open', 'Замовлено'],
        [['open', 'partial', '2031-05-14'], 'open', 'Приїхала частина, чекаємо 14 травня'], [['closed', 'delivered'], 'done', 'Отримано'], [['closed', 'delivered', null, 'service'], 'done', 'Виконано'],
        [['closed'], 'done', 'Закрито без закупівлі'], [['cancelled'], 'dropped', 'Вирішили не купувати'], [['cancelled', null, null, 'service'], 'dropped', 'Вирішили не замовляти']
    ]) assert.deepEqual(line(...args), { state, text }, args.join(' '));
});
