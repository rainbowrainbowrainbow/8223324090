'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadChat, channel, message, jsonResponse, ME } = require('./helpers/chat-page-harness');

async function setup() {
    const chat = loadChat();
    await chat.ready;
    const first = channel(7, { muted: false });
    const next = channel(8, { muted: false });
    chat.receive.setChannels([first, next]);
    chat.route('GET', /\/api\/chat\/channels$/, [first, next]);
    chat.route('GET', /\/guardian\/mutes\/active$/, []);
    chat.serve(first, [message(100, 1, { threadReplyCount: 1 })]);
    chat.serve(next, [message(200, 1, { channelId: 8 })]);
    await chat.receive.selectChannel(first);
    await chat.flush();
    return { chat, first, next };
}

for (const control of ['header', 'info panel']) {
    test(control + ' mute response updates only the original channel after switching chats', async () => {
        const { chat, first, next } = await setup();
        const pending = Promise.withResolvers();
        chat.route('PUT', /\/channels\/7\/mute$/, () => pending.promise);
        const bell = chat.doc.getElementById('chatMuteBtn');
        if (control === 'header') {
            bell.click();
        } else {
            chat.doc.getElementById('chatInfoBtn').click();
            await chat.flush();
            chat.doc.getElementById('_infoPanelMute').click();
        }
        await chat.flush();
        assert.equal(chat.sent('PUT', /\/mute$/).length, 0, 'the time is asked first');
        chat.doc.querySelector('.chat-mute-choices [data-period="always"]').click();
        await chat.flush();
        const requests = chat.sent('PUT', /\/mute$/);
        assert.equal(requests.length, 1);
        assert.match(requests[0].url, /\/channels\/7\/mute$/);
        assert.equal(requests[0].body.muted, true);
        await chat.receive.selectChannel(next);
        await chat.flush();

        pending.resolve(jsonResponse(200, { muted: true }));
        await chat.flush();
        assert.equal(chat.receive.currentChannel().id, 8);
        assert.equal(next.muted, false);
        assert.equal(bell.classList.contains('muted-bell'), false);
        assert.equal(first.muted, true);
        await chat.receive.selectChannel(first);
        await chat.flush();
        assert.equal(bell.classList.contains('muted-bell'), true);
    });
}

test('the notification switch sends the opposite mute flag in both directions', async () => {
    const { chat } = await setup();
    chat.route('PUT', /\/channels\/7\/mute$/, request => jsonResponse(200, { muted: request.body.muted }));
    chat.doc.getElementById('chatInfoBtn').click();
    await chat.flush();
    const toggle = chat.doc.getElementById('_infoPanelMute');
    for (const muted of [true, false]) {
        toggle.click();
        if (muted) chat.doc.querySelector('.chat-mute-choices [data-period="always"]').click();
        await chat.flush();
        const request = chat.sent('PUT', /\/channels\/7\/mute$/).at(-1);
        assert.equal(request.body.muted, muted);
        assert.equal(chat.receive.currentChannel().muted, muted);
        assert.equal(toggle.checked, !muted);
    }
});

test('a closed plus menu lets Escape reach the open picker before focus returns', async () => {
    const { chat } = await setup();
    const menu = chat.doc.getElementById('chatPlusMenu');
    const item = chat.doc.getElementById('chatEmojiMenuBtn');
    const plus = chat.doc.getElementById('chatPlusBtn');
    const escape = () => new chat.window.KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true
    });
    plus.click();
    assert.equal(menu.hidden, false);
    item.dispatchEvent(escape());
    assert.equal(menu.hidden, true);
    plus.click();
    item.click();
    assert.equal(menu.hidden, true);
    let bubbled = false;
    menu.parentElement.addEventListener('keydown', () => { bubbled = true; }, { once: true });
    item.dispatchEvent(escape());
    assert.equal(bubbled, true);
});

async function startReply() {
    const { chat } = await setup();
    const pending = Promise.withResolvers();
    chat.route('GET', /\/messages\/100\/thread$/, [message(101, 2, { threadRootId: 100 })]);
    chat.route('POST', /\/messages\/100\/thread$/, () => pending.promise);
    const input = chat.doc.getElementById('chatThreadInput');
    async function open() {
        chat.bubble(100).querySelector('.chat-thread-badge').click();
        await chat.flush();
    }
    function close() {
        chat.doc.getElementById('chatThreadClose').click();
    }
    async function type(text) {
        input.value = text;
        input.dispatchEvent(new chat.window.Event('input', { bubbles: true }));
        await chat.flush();
    }

    await open();
    await type('First reply');
    chat.doc.getElementById('chatThreadSendBtn').click();
    await chat.flush();
    const posts = chat.sent('POST', /\/messages\/100\/thread$/);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].body.content, 'First reply');

    async function acknowledge() {
        pending.resolve(jsonResponse(200, message(102, 3, {
            threadRootId: 100, userId: ME, content: 'First reply', clientMessageId: posts[0].body.clientMessageId
        })));
        await chat.flush();
    }
    return { chat, input, open, close, type, acknowledge };
}

test('a late reply acknowledgement preserves a newer draft saved on close', async () => {
    const thread = await startReply();
    await thread.type('Next draft');
    thread.close();
    await thread.acknowledge();
    await thread.open();
    assert.equal(thread.input.value, 'Next draft');
});

test('a late reply acknowledgement preserves both the visible and persisted draft', async () => {
    const thread = await startReply();
    await thread.type('Next draft');
    await thread.acknowledge();
    assert.equal(thread.input.value, 'Next draft');
    const store = thread.chat.window.ChatComposer.createStore({
        storage: thread.chat.window.localStorage, getUserId: () => ME
    });
    assert.equal(store.load(store.threadKey(100)).text, 'Next draft');
});

for (const closeBeforeAck of [false, true]) {
    test('an unchanged reply is cleared when acknowledged in ' + (closeBeforeAck ? 'a closed' : 'an open') + ' thread', async () => {
        const thread = await startReply();
        if (closeBeforeAck) thread.close();
        await thread.acknowledge();
        if (!closeBeforeAck) {
            assert.equal(thread.input.value, '');
            thread.close();
        }
        await thread.open();
        assert.equal(thread.input.value, '');
    });
}
