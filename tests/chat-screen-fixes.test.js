'use strict';

// Everyday behaviour of the chat page that used to surprise people: archiving, mentions of
// people outside the channel, removing a person.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadChat, jsonResponse, message, channel, ME, OTHER } = require('./helpers/chat-page-harness');

const PEOPLE = [
    { id: ME, username: 'me', displayName: 'Я Сам', role: 'admin' },
    { id: OTHER, username: 'olena', displayName: 'Олена Коваленко', role: 'user' },
    { id: 21, username: 'olha', displayName: 'Ольга Петренко', role: 'user' }
];

async function setup({ canManage = true, isDm = false } = {}) {
    const chat = loadChat();
    await chat.ready;
    const first = channel(1, { unreadCount: 4 });
    const open = channel(7, { canManage, isDm, dmOtherUserId: isDm ? OTHER : null });
    chat.confirms = [];
    chat.answer = true;
    chat.window.confirmModal = async (text, options) => { chat.confirms.push({ text, options }); return chat.answer; };
    chat.receive.setUsers(PEOPLE);
    chat.receive.setChannels([first, open]);
    chat.route('GET', /\/api\/chat\/channels$/, [first]);
    chat.serve(first, []);
    chat.serve(open, [message(100, 1)]);
    chat.route('GET', /\/channels\/7\/members/, PEOPLE.slice(0, 2));
    await chat.receive.selectChannel(open);
    await chat.flush();
    chat.input = chat.doc.getElementById('chatInput');
    chat.type = (text) => {
        chat.input.value = text;
        chat.input.setSelectionRange(text.length, text.length);
        chat.input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
    };
    chat.popup = () => [...chat.doc.querySelectorAll('#chatMentionPopup > *')].map((el) => (
        el.classList.contains('chat-mention-item') ? el.dataset.username : '[' + el.textContent + ']'
    ));
    chat.pick = async (username) => {
        chat.doc.querySelector('.chat-mention-item[data-username="' + username + '"]').click();
        await chat.flush();
    };
    chat.panel = async () => { chat.doc.getElementById('chatInfoBtn')?.click(); await chat.flush(); };
    return chat;
}

const shows = (chat) => ({
    current: chat.receive.currentChannel(),
    query: chat.window.location.search,
    focused: chat.doc.activeElement && chat.doc.activeElement.id,
    composerOff: chat.input.disabled,
    active: chat.doc.querySelectorAll('.chat-channel-item.active').length
});

describe('archiving the open channel', () => {
    const LIST_ONLY = { current: null, query: '', focused: '', composerOff: true, active: 0 };

    it('returns to the list and opens nobody else', async () => {
        const chat = await setup();
        await chat.panel();
        chat.input.focus();
        chat.requests.length = 0;
        chat.doc.querySelector('.chat-info-danger button').click();
        await chat.flush(30);
        assert.equal(chat.sent('PATCH', /\/channels\/7$/).length, 1);
        assert.deepEqual(shows(chat), LIST_ONLY);
        assert.match(chat.doc.getElementById('chatDialogState').textContent, /Виберіть чат.*«Канал 7».*архів/s);
        assert.equal(chat.sent('PUT', /\/read$/).length, 0, 'no other chat is marked read');
        assert.equal(chat.sent('GET', /\/channels\/1\//).length, 0);
        assert.equal(chat.receive.channels()[0].unreadCount, 4);
    });

    it('does the same when somebody else archives it, and a refresh of the list opens nothing', async () => {
        const chat = await setup();
        chat.receive.handleChatEvent({ eventType: 'chat:channel-archived', payload: { channelId: 7, archived: true } });
        await chat.flush(30);
        assert.equal(chat.receive.currentChannel(), null);
        await chat.receive.refreshChannelList();
        await chat.flush();
        assert.deepEqual(shows(chat), LIST_ONLY);
        await chat.receive.selectChannel(chat.receive.channels()[0]);
        await chat.flush();
        assert.equal(chat.window.location.search, '?channelId=1');
    });
});

describe('mentioning a person outside the channel', () => {
    it('shows members first and marks the others', async () => {
        const chat = await setup();
        chat.type('@ол');
        assert.deepEqual(chat.popup(), ['[Учасники]', 'olena', '[Не в каналі]', 'olha']);
        await chat.pick('olena');
        assert.equal(chat.input.value.trim(), '@olena');
        assert.equal(chat.confirms.length, 0);
    });

    it('adds the person only after a yes, then puts the mention in', async () => {
        const chat = await setup();
        chat.route('POST', /\/channels\/7\/members$/, { success: true });
        chat.answer = false;
        chat.type('Привіт @оль');
        await chat.pick('olha');
        assert.match(chat.confirms[0].text, /не в каналі/);
        assert.equal(chat.sent('POST', /members/).length, 0);
        assert.equal(chat.input.value, 'Привіт @оль');

        chat.answer = true;
        chat.type('Привіт @оль');
        await chat.pick('olha');
        assert.deepEqual(chat.sent('POST', /members/).map((r) => r.body), [{ userId: 21 }]);
        assert.equal(chat.input.value.trim(), 'Привіт @olha');
        chat.type('@оль');
        assert.deepEqual(chat.popup(), ['[Учасники]', 'olha']);
    });

    it('offers no way in without the right, and a refusal of the server adds nobody', async () => {
        const plain = await setup({ canManage: false });
        plain.type('@оль');
        assert.equal(plain.doc.querySelector('.chat-mention-item-add'), null);
        await plain.pick('olha');
        assert.equal(plain.confirms.length, 0);
        assert.equal(plain.sent('POST', /members/).length, 0);
        assert.equal(plain.input.value, '@оль');
        assert.match(plain.notices.at(-1).text, /не в каналі/);

        const refused = await setup();
        refused.route('POST', /members$/, () => jsonResponse(403, { error: 'no', code: 'channel_manage_required' }));
        refused.type('@оль');
        await refused.pick('olha');
        assert.equal(refused.input.value, '@оль');
        refused.type('@оль');
        assert.deepEqual(refused.popup(), ['[Не в каналі]', 'olha']);
    });

    it('offers only the two people of a private chat', async () => {
        const chat = await setup({ isDm: true });
        chat.type('@ол');
        assert.deepEqual(chat.popup(), ['[Учасники]', 'olena']);
    });
});

describe('removing a person from the channel', () => {
    it('names the person and keeps the focus on cancel', async () => {
        const chat = await setup();
        await chat.panel();
        chat.answer = false;
        chat.doc.querySelector('[data-remove-uid="' + OTHER + '"]').click();
        await chat.flush();
        assert.equal(chat.confirms[0].text, 'Прибрати Олена Коваленко з каналу?');
        assert.equal(chat.confirms[0].options.initialFocus, '.confirm-cancel');
        assert.equal(chat.sent('DELETE', /members/).length, 0);
        chat.answer = true;
        chat.doc.querySelector('[data-remove-uid="' + OTHER + '"]').click();
        await chat.flush();
        assert.equal(chat.sent('DELETE', /\/channels\/7\/members\/9$/).length, 1);
    });
});

describe('without the live connection', () => {
    it('asks for new messages until the connection is back, only while the tab is visible', async () => {
        const chat = await setup();
        let live = false;
        chat.window.ParkWS.isConnected = () => live;
        const status = (connected) => chat.window.dispatchEvent(new chat.window.CustomEvent('wsStatusChange', { detail: { connected } }));
        // Requests set timers of their own (their time limit), so the polling ones are told apart by length.
        const polling = () => chat.timers.filter((timer) => timer.ms === 5000 || timer.ms === 12000);
        const tick = async () => { const timer = polling().at(-1); timer.fn(); await chat.flush(20); return timer.ms; };
        const asked = () => chat.sent('GET', /\/channels\/7\/changes/).length;
        const missed = [message(101, 2), message(102, 3), message(103, 4)];
        chat.route('GET', /\/channels\/7\/changes\?/, () => jsonResponse(200, { messages: missed, changed: [], cursor: 'x', hasMore: false }));
        chat.timers.length = 0;
        chat.requests.length = 0;

        status(false);
        status(false); // every failed reconnect reports it again
        assert.deepEqual(chat.timers.map((timer) => timer.ms), [5000]);
        await tick();
        assert.equal(asked(), 1);
        await tick();
        assert.equal(asked(), 2);
        const shown = [...chat.doc.querySelectorAll('#chatMessages .chat-message')].map((el) => Number(el.dataset.messageId));
        assert.deepEqual(shown, [100, 101, 102, 103], 'once each and in order');

        Object.defineProperty(chat.doc, 'visibilityState', { configurable: true, get: () => 'hidden' });
        assert.ok(await tick() <= 15000);
        assert.equal(asked(), 2, 'a hidden tab asks nothing');
        Object.defineProperty(chat.doc, 'visibilityState', { configurable: true, get: () => 'visible' });

        live = true;
        const late = polling().at(-1);
        status(true);
        await chat.flush(20);
        assert.equal(asked(), 3, 'one catch-up on reconnect');
        const waiting = polling().length;
        late.fn();
        await chat.flush();
        assert.equal(asked(), 3);
        assert.equal(polling().length, waiting, 'the polling is over');
    });
});

function key(chat, name) {
    const event = new chat.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    chat.input.dispatchEvent(event);
}

describe('editing a message', () => {
    const preview = (chat, id) => chat.doc.querySelector('.chat-channel-item[data-channel-id="' + id + '"] .chat-channel-preview').textContent;
    const edit = (chat, channelId, msg) => {
        chat.receive.handleChatEvent({ eventType: 'chat:edit', payload: { channelId, message: { ...msg, editedAt: '2026-12-26T12:00:00.000Z' } } });
        return chat.flush(20);
    };

    it('changes the list only when it is the last message, in any chat', async () => {
        const chat = await setup();
        const last = message(50, 9, { content: 'Старе', createdAt: '2026-12-26T10:00:00.000Z' });
        const row = channel(1, { lastMessageContent: 'Старе', lastMessageAt: last.createdAt, lastMessageUserId: OTHER, lastMessageDisplayName: 'Олена Коваленко' });
        chat.receive.setChannels([row, chat.receive.currentChannel()]);
        await edit(chat, 1, { ...last, content: 'Нове' });
        assert.equal(preview(chat, 1), 'Олена К.: Нове');
        await edit(chat, 1, message(40, 4, { content: 'Давнє', createdAt: '2026-12-26T09:00:00.000Z' }));
        assert.equal(preview(chat, 1), 'Олена К.: Нове');
    });

    it('keeps the mark visible in a grouped message', () => {
        const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../css/chat.css'), 'utf8');
        assert.match(css, /\.grouped \.chat-bubble-header > :not\(\.chat-bubble-time, \.chat-bubble-edited\)/);
    });
});

describe('the list of commands after «/»', () => {
    it('Enter takes the command and sends nothing; Escape closes; a slash inside a text is a text', async () => {
        const templates = [{ id: 1, shortcut: 'шапка', content: 'Готовий текст' }, { id: 2, shortcut: 'шарф', content: 'Другий текст' }];
        const chat = loadChat({ early: [{ method: 'GET', pattern: /\/templates$/, handler: () => jsonResponse(200, templates) }] });
        await chat.ready;
        await chat.open(channel(7), [message(100, 1)]);
        await chat.flush(20);
        chat.input = chat.doc.getElementById('chatInput');
        const type = (text) => {
            chat.input.value = text;
            chat.input.setSelectionRange(text.length, text.length);
            chat.input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
        };
        const popup = () => chat.doc.querySelector('.chat-slash-item')?.parentElement;
        const sends = () => chat.sent('POST', /messages$/).length;

        type('/ша');
        await chat.flush();
        assert.equal(popup().style.display, 'block');
        key(chat, 'ArrowDown');
        key(chat, 'Enter');
        await chat.flush();
        assert.equal(chat.input.value, 'Другий текст');
        assert.equal(popup().style.display, 'none');
        assert.equal(sends(), 0);

        type('/ша');
        key(chat, 'Escape');
        assert.equal(popup().style.display, 'none');

        type('10/20 дітей');
        key(chat, 'Enter');
        await chat.flush(20);
        assert.equal(sends(), 1);
    });
});

describe('the day label', () => {
    it('stands once, above the first message of the day the person sends', async () => {
        const chat = await setup();
        chat.serve(chat.receive.currentChannel(), []);
        chat.route('POST', /messages$/, (request) => jsonResponse(200, message(199 + chat.sent('POST', /messages$/).length, 2, {
            content: request.body.content, userId: ME, clientMessageId: request.body.clientMessageId, createdAt: new Date().toISOString()
        })));
        for (const text of ['Перше', 'Друге']) {
            chat.input.value = text;
            await chat.send.sendMessage();
            await chat.flush(20);
        }
        const rows = [...chat.doc.getElementById('chatMessages').children];
        const today = rows.filter((el) => el.dataset.day).at(-1);
        assert.equal(rows.filter((el) => el.dataset.day === today.dataset.day).length, 1);
        assert.match(today.nextElementSibling.textContent, /Перше/);
        assert.match(rows.at(-1).textContent, /Друге/);
    });
});

describe('opening a thread', () => {
    it('puts the caret in the answer field on a computer', async () => {
        const chat = await setup();
        const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../js/chat-page.js'), 'utf8');
        assert.match(source, /\(_threadInput && !_isTouchScreen\(\) \? _threadInput : _threadPanel\)\.focus/);
        assert.ok(chat.doc.getElementById('chatThreadInput'));
    });
});

describe('two people with the same short name', () => {
    it('get their job titles in the list and in the conversation', async () => {
        const chat = await setup({ isDm: true });
        chat.receive.setUsers([
            { id: OTHER, username: 'ira1', displayName: 'Іра Коваленко', position: 'Аніматор' },
            { id: 21, username: 'ira2', displayName: 'Кузьменко Іра', position: 'Касир' }
        ]);
        const dm = channel(7, { isDm: true, dmOtherUserId: OTHER, name: 'Іра Коваленко' });
        chat.receive.setChannels([dm]);
        await chat.open(dm, [message(100, 1, { userId: OTHER, displayName: 'Іра Коваленко' })]);
        await chat.flush(20);
        const name = chat.doc.querySelector('.chat-channel-item[data-channel-id="7"] .chat-channel-name');
        assert.equal(name.textContent, 'Іра Коваленко Аніматор');
        assert.equal(name.title, 'Іра Коваленко');
        assert.match(chat.bubble(100).querySelector('.chat-bubble-header').textContent, /^Іра К\. Аніматор/);
    });
});

describe('a message that is also listed in a reminder or a pinned row', () => {
    it('gets the reaction itself', async () => {
        const chat = await setup();
        const row = chat.doc.createElement('div');
        row.dataset.messageId = '100';
        chat.doc.body.prepend(row);
        chat.receive.handleChatEvent({
            eventType: 'chat:reaction',
            payload: { channelId: 7, messageId: 100, reactions: [{ emoji: '👍', count: 1, users: [{ userId: OTHER }] }] }
        });
        await chat.flush();
        assert.equal(row.innerHTML, '');
        assert.match(chat.bubble(100).querySelector('.chat-reactions').textContent, /👍/);
    });

    it('is never looked up by its id alone', () => {
        const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '../js/chat-page.js'), 'utf8');
        assert.doesNotMatch(source, /querySelector\('\[data-message-id/);
    });
});
