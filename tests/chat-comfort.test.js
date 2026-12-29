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
    const chip = (chat, on) => chat.receive.handleChatEvent({ eventType: 'chat:reaction', payload: { channelId: 7, messageId: 11, reactions: on ? [{ emoji: '👍', userId: ME, username: 'me' }] : [] } });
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

describe('a draft in the chat list', () => {
    const row = (chat, id) => chat.doc.querySelector(`.chat-channel-item[data-channel-id="${id}"] .chat-channel-preview`);

    it('shows for a chat that was left, and goes with the text', async () => {
        const chat = loadChat();
        await chat.ready;
        const [one, two] = [channel(7, { lastMessageContent: 'Останнє', lastMessageAt: '2026-12-17T10:00:00Z' }), channel(8)];
        chat.receive.setChannels([one, two]);
        chat.serve(two, []);
        await chat.open(one, []);
        type(chat, 'Привезіть <b>торт</b>\nдо третьої');
        await chat.flush();
        assert.doesNotMatch(row(chat, 7).textContent, /Чернетка/, 'the open chat shows it in the field');
        await chat.receive.selectChannel(two);
        await chat.flush();
        assert.equal(row(chat, 7).textContent, 'Чернетка: Привезіть <b>торт</b> до третьої');
        assert.equal(row(chat, 7).querySelectorAll('b').length, 1, 'the text stays a text');
        await chat.receive.selectChannel(one);
        type(chat, '');
        await chat.receive.selectChannel(two);
        await chat.flush();
        assert.match(row(chat, 7).textContent, /Останнє/);
    });

    it('takes the newer draft of another tab and leaves out a quote without words', () => {
        const Composer = require('../js/chat-composer.js');
        const map = new Map();
        const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
        let changes = 0;
        const make = (extra) => Composer.createStore({ storage, getUserId: () => 5, now: () => 1000, ...extra });
        const [here, there] = [make({ onChange: () => { changes++; } }), make()];
        const state = (extra) => ({ ...Composer.emptyState(), ...extra });
        here.save('c:1', state({ text: 'моє' }));
        here.save('c:2', state({ reply: { id: 4, content: 'x' } }));
        here.save('c:3', state({ missingFile: 'план.pdf' }));
        assert.equal(changes, 3);
        assert.deepEqual(here.drafts(), { 'c:1': { text: 'моє', fileName: '' }, 'c:3': { text: '', fileName: 'план.pdf' } });
        there.load('c:1');
        there.save('c:1', state({ text: 'новіше' }));
        assert.equal(here.drafts()['c:1'].text, 'новіше');
        there.clear('c:1');
        assert.equal(here.drafts()['c:1'], undefined);
        here.save('c:4', state({ text: 'старий текст', edit: { id: 1 }, preEditText: 'своє' }));
        assert.equal(here.drafts()['c:4'].text, 'своє', 'an edit is not a draft');
    });
});

describe('mentions nobody looked at', () => {
    const Marks = require('../js/chat-mention-marks.js');
    const storageOf = (map) => ({ getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) });
    const ids = (store, ch) => store.list(ch).map((item) => item.id);

    it('stay after the chat is marked read, until they were on screen', () => {
        const map = new Map();
        const make = (user = 5) => Marks.createStore({ storage: storageOf(map), getUserId: () => user, now: () => 1000 });
        const store = make();
        const ch = { id: 7, lastReadSeq: 3, unreadMentions: [{ id: 14, seq: 4 }, { id: 19, seq: 9, threadRootId: 12 }] };
        assert.deepEqual(ids(store, ch), [14, 19]);
        store.keepUnseen(ch);
        ch.lastReadSeq = 20;
        const reloaded = { id: 7, lastReadSeq: 20, unreadMentions: [] };
        assert.deepEqual(ids(make(), reloaded), [14, 19]);
        assert.equal(make().list(reloaded)[1].root, 12, 'a mention in a thread knows its thread');
        store.see([14]);
        assert.deepEqual(ids(make(), reloaded), [19]);
        assert.deepEqual(ids(make(6), reloaded), [], 'another account on this device starts empty');
    });

    it('leave when the chat was read on another device', () => {
        const store = Marks.createStore({ storage: null, getUserId: () => 5 });
        const ch = { id: 7, lastReadSeq: 3, unreadMentions: [{ id: 14, seq: 4 }] };
        assert.deepEqual(ids(store, ch), [14]);
        assert.deepEqual(ids(store, { id: 7, lastReadSeq: 9, unreadMentions: [] }), []);
        store.add(ch, { id: 30, seq: 2 });
        assert.deepEqual(ids(store, ch), [30, 14], 'an event that came after the reading still counts');
    });

    it('are asked for in one query and only for this person', async () => {
        const id = require.resolve('../db');
        const old = require.cache[id];
        const queries = [];
        const pool = {
            async query(sql, params) {
                queries.push({ sql, params });
                if (/FROM chat_mentions/.test(sql)) return { rows: [{ id: 14, channel_id: 1, seq: '4', thread_root_id: null }] };
                if (/AS unread_count/.test(sql)) return { rows: [{ id: 1, name: 'А' }, { id: 2, name: 'Б' }] };
                return { rows: [] };
            }
        };
        const service = require.resolve('../services/chatService');
        delete require.cache[service];
        require.cache[id] = { id, filename: id, loaded: true, exports: { pool } };
        try {
            const list = await require('../services/chatService').getChannels(5);
            assert.deepEqual(list.map((ch) => ch.unreadMentions), [[{ id: 14, seq: 4, threadRootId: null }], []]);
            const asked = queries.filter((q) => /FROM chat_mentions/.test(q.sql));
            assert.equal(asked.length, 1);
            assert.deepEqual(asked[0].params, [5, [1, 2]]);
        } finally {
            delete require.cache[service];
            if (old) require.cache[id] = old; else delete require.cache[id];
        }
    });

    it('show «@» in the list as soon as the event comes', async () => {
        const chat = loadChat();
        await chat.ready;
        const [one, two] = [channel(7), channel(8, { unreadMentions: [{ id: 80, seq: 1, threadRootId: null }] })];
        chat.receive.setChannels([one, two]);
        await chat.open(one, [message(11, 1)]);
        const marks = () => [...chat.doc.querySelectorAll('.chat-channel-mention')].map((el) => el.closest('.chat-channel-item').dataset.channelId);
        assert.deepEqual(marks(), ['8']);
        chat.receive.handleChatEvent({ eventType: 'chat:message-deleted', payload: { channelId: 8, messageId: 80 } });
        chat.receive.handleChatEvent({ eventType: 'chat:delete', payload: { channelId: 8, messageId: 80 } });
        await chat.flush();
        assert.deepEqual(marks(), []);
        chat.receive.handleChatEvent({ eventType: 'chat:mention', payload: { channelId: 8, messageId: 81, seq: 2, threadRootId: null } });
        await chat.flush();
        assert.deepEqual(marks(), ['8']);
    });
});

describe('a quoted part', () => {
    const TEXT = 'Приїду на вул. Садову о 14.30. Торт уже везуть! Свічки?\nДякую @maria.k';

    it('is one sentence or line, never half of an address', () => {
        assert.deepEqual(H.textParts(TEXT), ['Приїду на вул. Садову о 14.30.', 'Торт уже везуть!', 'Свічки?', 'Дякую @maria.k']);
        assert.deepEqual(H.textParts('Одне слово'), ['Одне слово']);
        assert.deepEqual(H.textParts('...\n\n!'), []);
        for (const part of H.textParts(TEXT)) assert.equal(H.quotedPart(TEXT, part), part);
    });

    it('is stored only when the message has it', () => {
        assert.equal(H.quotedPart(TEXT, 'Торта не буде'), '');
        assert.equal(H.quotedPart(TEXT, { text: 'Торт' }), '');
        assert.equal(H.quotedPart(TEXT, 'Свічки?  Дякую'), 'Свічки? Дякую');
        const long = 'а'.repeat(299) + '😀 кінець';
        assert.equal(H.quotedPart(long, long), 'а'.repeat(299), 'half of an emoji is cut off');
    });

    const reply = (extra = {}) => message(12, 2, {
        replyTo: 11, replyContent: TEXT, replyUserId: OTHER, replyUsername: 'other', metadata: { quote: { text: 'Торт уже везуть!' } }, ...extra
    });
    const quote = (chat, id = 12) => chat.bubble(id).querySelector('.chat-reply-block-text').textContent;

    it('is shown, follows an edit of the original and goes with it', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(7), [message(11, 1, { userId: OTHER, content: TEXT }), reply()]);
        assert.equal(quote(chat), 'Торт уже везуть!');
        const edit = (content) => chat.receive.handleChatEvent({ eventType: 'chat:edit', payload: { channelId: 7, messageId: 11, content } });
        edit('Торта не буде');
        assert.equal(quote(chat), 'Торта не буде', 'a part that is gone is not put into somebody\'s mouth');
        edit(TEXT);
        assert.equal(quote(chat), 'Торт уже везуть!');
        chat.receive.handleChatEvent({ eventType: 'chat:delete', payload: { channelId: 7, messageId: 11 } });
        assert.equal(quote(chat), 'Повідомлення видалено');
        assert.doesNotMatch(chat.bubble(12).outerHTML, /везуть/);
    });

    it('is picked from the menu and travels with the message and the draft', async () => {
        const chat = loadChat();
        await chat.ready;
        const [one, two] = [channel(7), channel(8)];
        chat.receive.setChannels([one, two]);
        chat.serve(two, []);
        await chat.open(one, [message(11, 1, { userId: OTHER, content: TEXT })]);
        chat.bubble(11).dispatchEvent(new chat.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
        chat.doc.querySelector('#chatContextMenu [data-action="quote-part"]').click();
        const parts = [...chat.bubble(11).querySelectorAll('.chat-quote-part')];
        assert.equal(parts.length, 4);
        parts[1].click();
        assert.equal(chat.doc.querySelector('.chat-quote-picker'), null);
        const preview = () => chat.doc.getElementById('chatReplyContent').textContent;
        assert.equal(preview(), 'Торт уже везуть!');
        await chat.receive.selectChannel(two);
        chat.serve(one, [message(11, 1, { userId: OTHER, content: TEXT })]);
        await chat.receive.selectChannel(one);
        assert.equal(preview(), 'Торт уже везуть!');
        type(chat, 'Чудово');
        chat.doc.getElementById('chatSendBtn').click();
        await chat.flush();
        const [sent] = chat.sent('POST', /\/channels\/7\/messages$/);
        const body = typeof sent.body === 'string' ? JSON.parse(sent.body) : sent.body;
        assert.deepEqual([body.replyTo, body.replyQuote], ['11', 'Торт уже везуть!']);
    });
});

describe('the keyboard', () => {
    const press = (chat, key, extra = {}) => {
        const event = new chat.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
        chat.doc.getElementById('chatInput').dispatchEvent(event);
        return event.defaultPrevented;
    };
    const editing = (chat) => chat.doc.getElementById('chatEditPreview').style.display === 'flex';

    it('arrow up in an empty field edits the last own message that can be edited', async () => {
        const chat = loadChat();
        await chat.ready;
        await chat.open(channel(7), [
            message(11, 1, { userId: ME, content: 'перше' }), message(12, 2, { userId: ME, content: 'моє останнє' }),
            message(13, 3, { userId: ME, content: 'чуже', metadata: { forwarded: { fromMessageId: 1 } } }), message(14, 4, { userId: OTHER })
        ]);
        type(chat, 'х');
        assert.equal(press(chat, 'ArrowUp'), false, 'in a text it stays an arrow');
        type(chat, '');
        assert.equal(press(chat, 'ArrowUp', { shiftKey: true }), false);
        assert.equal(editing(chat), false);
        assert.equal(press(chat, 'ArrowUp'), true);
        assert.equal(chat.doc.getElementById('chatInput').value, 'моє останнє');
        assert.equal(editing(chat), true);
        press(chat, 'Escape');
        assert.deepEqual([editing(chat), chat.doc.getElementById('chatInput').value], [false, '']);
    });
});
