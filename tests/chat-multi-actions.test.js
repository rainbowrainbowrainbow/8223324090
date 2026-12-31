'use strict';

// Several messages at once and requests with «Беру»: what needs no page and no database.
// Real clicks: tests/browser/chat-multi-actions-actual-app.js. Spec: docs/specs/chat-multi-actions.md

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const selection = require('../js/chat-selection');
const { cardHtml } = require('../js/chat-record-cards');
const { requestCard, titleOf } = require('../services/chatCards/requests');
const { FORWARD_MAX } = require('../services/chatForwarding');

const item = (over) => ({ id: '1', seq: 1, name: 'Орися', time: '1 січ., 10:00', text: 'Привіт', canTask: true, canDelete: false, ...over });
const html = (card, ui) => cardHtml({ kind: 'request', ...card }, ui, () => 'о 10:00');

describe('choosing several messages', () => {
    it('chooses no more than the server forwards', () => assert.equal(selection.MAX, FORWARD_MAX));

    it('counts in Ukrainian', () => {
        assert.deepEqual([1, 3, 5, 11, 21, 12].map(selection.messagesText),
            ['1 повідомлення', '3 повідомлення', '5 повідомлень', '11 повідомлень', '21 повідомлення', '12 повідомлень']);
    });

    it('copies one text as it is and several with names, without empty ones', () => {
        assert.equal(selection.joinTexts([item(), item({ text: '' })]), 'Привіт');
        assert.equal(selection.joinTexts([item(), item({ name: 'Тимко', text: 'Бачу' })]),
            'Орися, 1 січ., 10:00:\nПривіт\n\nТимко, 1 січ., 10:00:\nБачу');
        assert.equal(selection.joinTexts([]), '');
    });

    it('offers only what at least one chosen message allows', () => {
        assert.deepEqual(selection.offers([]), { forward: false, copy: false, task: false, delete: false });
        assert.deepEqual(selection.offers([item({ text: '', canTask: false }), item({ canTask: false, canDelete: true })]),
            { forward: true, copy: true, task: false, delete: true });
    });
});

describe('a request', () => {
    it('starts without a task and says nothing about one', () => {
        assert.deepEqual(requestCard(), { kind: 'request', recordId: '', metadata: { recordCard: { kind: 'request' } } });
    });

    it('takes the first line as the title and never cuts a letter in half', () => {
        assert.equal(titleOf('  Принести стільці\nу велику залу '), 'Принести стільці');
        const long = titleOf('🎈'.repeat(120));
        assert.equal(Array.from(long).length, 100);
        assert.ok(long.endsWith('🎈…'));
    });

    it('shows «Беру» only to who may take it', () => {
        assert.match(html({ state: 'free', canTake: true }), /Беру/);
        assert.doesNotMatch(html({ state: 'free', canTake: false }), /<button/);
    });

    it('gives the buttons to the owner of the task and only the name to others', () => {
        const mine = html({ state: 'taken', mine: true, by: 'Я', at: 'x', url: '/tasks?id=5' });
        assert.match(mine, /Готово/);
        assert.match(mine, /Не зможу/);
        assert.match(mine, /Відкрити задачу/);
        const other = html({ state: 'taken', mine: false, by: '<b>Ганна</b>', at: 'x' });
        assert.doesNotMatch(other, /<button|<a |<b>/);
        assert.match(other, /Виконує: &lt;b&gt;Ганна/);
        assert.doesNotMatch(html({ state: 'done', by: 'Ганна', at: 'x' }), /<button/);
    });
});
