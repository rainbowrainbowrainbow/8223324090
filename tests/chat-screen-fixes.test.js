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
