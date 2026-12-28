'use strict';

// Everyday comfort of the chat page: the «@» list, a double tap, drafts in the list, mention marks,
// voice speed, quoting a part and the keyboard. Layout and gestures: tests/browser/chat-comfort-browser-smoke.js
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const H = require('../js/chat-ui-helpers.js');
const { loadChat, jsonResponse, message, channel, ME, OTHER } = require('./helpers/chat-page-harness');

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

describe('a like', () => {
    const chip = (chat, on) => chat.receive.handleChatEvent({ detail: { eventType: 'chat:reaction', payload: { channelId: 7, messageId: 11, reactions: on ? [{ emoji: '👍', userId: ME, username: 'me' }] : [] } } });
    const press = (chat, index = 0) => {
        chat.bubble(11).dispatchEvent(new chat.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
        chat.doc.querySelectorAll('#chatContextReactions button')[index].click();
    };

    it('a second one before the answer takes it off, in order', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(7), [message(11, 1)]);
        press(chat);
        press(chat);
        await chat.flush();
        assert.deepEqual(chat.sent('POST', /reactions$/).length, 1);
        assert.deepEqual(chat.sent('DELETE', /reactions\//).length, 1);
        assert.ok(chat.requests.findIndex((r) => r.method === 'DELETE') > chat.requests.findIndex((r) => /reactions$/.test(r.url)));
    });

    it('one from the other people does not hide a refusal of ours', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(7), [message(11, 1)]);
        chat.route('POST', /reactions$/, () => jsonResponse(500, { error: 'x' }));
        press(chat);
        await chat.flush();
        assert.match(chat.notices.at(-1).text, /Реакцію не поставлено/);
        chat.route('POST', /reactions$/, {});
        press(chat);
        await chat.flush();
        assert.equal(chat.sent('POST', /reactions$/).length, 2, 'after a refusal the next tap likes again');
        chip(chat, true);
        press(chat);
        await chat.flush();
        assert.equal(chat.sent('DELETE', /reactions\//).length, 1);
    });

    it('is not offered under a sticker', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(7), [message(11, 1, { contentType: 'sticker', content: '👍' })]);
        chat.bubble(11).dispatchEvent(new chat.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        assert.equal(chat.doc.getElementById('chatContextReactions').hidden, true);
        assert.equal(chat.doc.getElementById('chatContextMenu').style.display, 'block');
    });
});
