'use strict';

// Everyday comfort of the chat page: the «@» list, a double tap, drafts in the list, mention marks,
// voice speed, quoting a part and the keyboard. Layout and gestures: tests/browser/chat-comfort-browser-smoke.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const H = require('../js/chat-ui-helpers.js');
const { loadChat, message, channel, ME, OTHER } = require('./helpers/chat-page-harness');

const type = (chat, value, id = 'chatInput') => {
    const input = chat.doc.getElementById(id);
    input.focus();
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
    return input;
};

describe('the «@» list', () => {
    it('finds a person by the login, the first name or the last name', () => {
        const user = { username: 'maria.k', displayName: 'Коваль Марʼяна' };
        for (const typed of ['', 'mar', 'ков', 'Мар', "мар'я", 'мар’я', 'коваль м']) assert.equal(H.mentionMatches(user, typed), true, typed);
        for (const typed of ['оваль', 'k', 'петро']) assert.equal(H.mentionMatches(user, typed), false, typed);
        assert.equal(H.mentionMatches({ username: 'bot', displayName: null }, 'b'), true);
    });

    it('shows every member that fits, not the first six', async () => {
        const chat = loadChat();
        await chat.ready;
        const people = Array.from({ length: 23 }, (_, i) => ({ id: 100 + i, username: 'person' + i, displayName: 'Вигадане Тест' + i }));
        chat.receive.setUsers(people);
        const room = channel(7, { type: 'group' });
        chat.receive.setChannels([room]);
        chat.serve(room, []);
        chat.route('GET', /\/channels\/7\/members$/, people);
        await chat.receive.selectChannel(room);
        await chat.flush();
        type(chat, '@тест');
        assert.equal(chat.doc.querySelectorAll('.chat-mention-item').length, 23);
    });
});
