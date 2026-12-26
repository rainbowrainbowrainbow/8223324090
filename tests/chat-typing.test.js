'use strict';

// «друкує»: under the name in the header and instead of the last message in the chat list,
// and nothing on the page that changes height while people type.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadChat, message, channel, ME, OTHER } = require('./helpers/chat-page-harness');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const PEOPLE = [
    { id: ME, username: 'me', displayName: 'Я Сам' },
    { id: OTHER, username: 'ira', displayName: 'Іра Коваленко' },
    { id: 21, username: 'nazar', displayName: 'Назар Бойко' },
    { id: 22, username: 'olha', displayName: 'Ольга Петренко' }
];

async function setup() {
    const chat = loadChat();
    await chat.ready;
    const last = { lastMessageAt: '2026-12-17T10:00:00.000Z', lastMessageContent: 'Останнє', lastMessageContentType: 'text' };
    const team = channel(7, { ...last, description: 'Опис' });
    const direct = channel(8, { ...last, isDm: true, dmOtherUserId: OTHER, name: 'Іра Коваленко' });
    chat.receive.setUsers(PEOPLE);
    chat.receive.setChannels([team, direct]);
    chat.serve(team, [message(100, 1)]);
    chat.serve(direct, [message(200, 1)]);
    chat.route('GET', /\/channels\/7\/members/, PEOPLE);
    chat.open = async (which) => { await chat.receive.selectChannel(which === 'direct' ? direct : team); await chat.flush(); };
    chat.typing = (channelId, username, userId) => chat.receive.handleChatEvent({
        eventType: 'chat:typing', payload: { channelId, username, userId: userId || PEOPLE.find((p) => p.username === username).id }
    });
    chat.header = () => chat.doc.getElementById('chatHeaderDesc').textContent;
    chat.row = (id) => chat.doc.querySelector('.chat-channel-item[data-channel-id="' + id + '"]');
    chat.preview = (id) => [...chat.row(id).querySelectorAll('.chat-channel-preview')].filter((el) => !el.hidden).map((el) => el.textContent).join('|');
    await chat.open('team');
    return chat;
}

describe('who is typing', () => {
    it('names one, two and counts more people in a channel', async () => {
        const chat = await setup();
        const usual = chat.header();
        assert.match(usual, /4 учасники/);
        chat.typing(7, 'ira');
        assert.equal(chat.header(), 'Іра К. друкує');
        assert.equal(chat.preview(7), 'Іра К. друкує');
        chat.typing(7, 'nazar');
        assert.equal(chat.header(), 'Іра К. і Назар Б. друкують');
        chat.typing(7, 'olha');
        assert.equal(chat.header(), '3 людини друкують');
        assert.equal(chat.preview(7), '3 людини друкують');
    });

    it('needs no name in a direct chat, and shows in the list while another chat is open', async () => {
        const chat = await setup();
        const row = chat.row(8);
        chat.typing(8, 'ira');
        assert.equal(chat.preview(8), 'друкує');
        assert.equal(chat.row(8), row, 'the row stays the same element, so a tap on it is not lost');
        assert.doesNotMatch(chat.header(), /друку/, 'the open chat has nothing to do with it');
        await chat.open('direct');
        assert.equal(chat.header(), 'друкує');
        await chat.open('team');
        assert.doesNotMatch(chat.header(), /друку/);
    });

    it('goes away at once when the message arrives', async () => {
        const chat = await setup();
        const usual = chat.header();
        chat.typing(7, 'ira');
        chat.typing(8, 'ira');
        chat.receive.handleChatEvent({ eventType: 'chat:message', payload: { message: message(101, 2, { userId: OTHER, username: 'ira', content: 'Готово' }) } });
        assert.equal(chat.header(), usual);
        assert.doesNotMatch(chat.preview(7), /друку/);
        assert.equal(chat.preview(8), 'друкує', 'typing in another chat is another matter');
    });

    it('goes away within five seconds of silence, and stays while the person types', (t) => setup().then((chat) => {
        const usual = chat.header();
        const timers = [];
        const { setTimeout: later, clearTimeout: cancel } = chat.window;
        t.after(() => Object.assign(chat.window, { setTimeout: later, clearTimeout: cancel }));
        chat.window.setTimeout = (run, ms) => timers.push({ run, ms, on: true });
        chat.window.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].on = false; };
        chat.typing(7, 'ira');
        chat.typing(7, 'ira');
        const live = timers.filter((timer) => timer.on);
        assert.equal(live.length, 1, 'a repeated event only moves the end');
        assert.ok(live[0].ms > 3000 && live[0].ms < 5000, String(live[0].ms));
        live[0].run();
        assert.equal(chat.header(), usual);
        assert.equal(chat.preview(7), chat.row(7).querySelector('.chat-channel-preview').textContent);
    }));

    it('never shows my own typing, and an emptied field is not typing', async () => {
        const chat = await setup();
        chat.typing(7, 'me');
        assert.doesNotMatch(chat.header(), /друку/);
        const sent = [];
        chat.window.ParkWS = { ...chat.window.ParkWS, sendChatTyping: (id) => sent.push(id) };
        const input = chat.doc.getElementById('chatInput');
        for (const text of ['Привіт', '']) {
            input.value = text;
            input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
        }
        assert.deepEqual(sent, [7]);
    });
});

describe('typing moves nothing on the screen', () => {
    const css = read('css/chat.css');
    const rule = (selector) => css.slice(css.indexOf('\n' + selector + ' {')).match(/\{([^}]*)\}/)[1];

    it('the send button is as tall as the microphone it replaces', () => {
        const height = (selector) => rule(selector).match(/(?:^|\s)height: (\d+px)/)[1];
        assert.equal(height('.chat-send-btn'), height('.chat-voice-btn:hover'));
    });

    it('the background is a layer sized by the window, not by the feed', async () => {
        assert.match(rule('.chat-wallpaper'), /height: 100lvh/);
        assert.doesNotMatch(rule('.chat-messages'), /background/);
        assert.doesNotMatch(read('css/chat-wallpapers.css'), /\.chat-messages/);
        const chat = await setup();
        assert.ok(chat.doc.getElementById('chatWallpaper').dataset.wallpaper);
        assert.equal(chat.doc.getElementById('chatMessages').dataset.wallpaper, undefined);
    });

    it('there is no typing row above the input any more', () => {
        assert.doesNotMatch(read('chat.html'), /chatTyping|chat-typing/);
    });

    it('the dots stand still for people who asked for less motion', () => {
        assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\n    \.chat-typing-dots i \{\n        animation:/);
        assert.doesNotMatch(rule('.chat-typing-dots i'), /animation/);
    });
});
