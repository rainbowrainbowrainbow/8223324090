const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadChat, message, channel, jsonResponse } = require('./helpers/chat-page-harness');

const at = (day) => new Date(Date.UTC(2026, 11, day, 10)).toISOString();
const CHATS = [
    channel(1),
    ...['Бар', 'Кухня', 'Аніматори', 'Склад', 'Каса', 'Зал', 'Банкети'].map((name, i) => channel(i + 2, { name, lastMessageAt: at(i + 1) }))
];

async function opened(messages) {
    const chat = loadChat();
    await chat.ready;
    chat.receive.setChannels(CHATS);
    await chat.open(CHATS[0], messages);
    chat.route('GET', /\/channels$/, CHATS);
    const $ = (id) => chat.doc.getElementById(id);
    const targets = () => [...chat.doc.querySelectorAll('.chat-forward-item')];
    const pick = (name) => targets().find((el) => el.textContent.includes(name)).click();
    return { chat, $, targets, pick };
}

const FORWARD = /\/messages\/forward$/;

describe('forward dialog', () => {
    it('sends only after «Надіслати», with nothing but the number of the message', async () => {
        const { chat, $, pick } = await opened([message(10, 10, { content: 'Перший рядок\n*Другий*' })]);
        chat.route('POST', FORWARD, () => jsonResponse(201, { sent: [{ messageId: 10, message: {} }], failed: [] }));
        await chat.feed.forwardMessage(10);
        assert.equal($('chatForwardOverlay').style.display, 'flex');
        assert.equal($('chatForwardSend').disabled, true);
        $('chatForwardSend').click();
        pick('Кухня');
        await chat.flush();
        assert.equal(chat.sent('POST', /./).length, 0, 'choosing a chat sends nothing');
        assert.equal(chat.doc.querySelectorAll('.chat-forward-item[aria-pressed="true"]').length, 1);

        $('chatForwardSend').click();
        $('chatForwardSend').click();
        await chat.flush();
        const [request, ...rest] = chat.sent('POST', FORWARD);
        assert.equal(rest.length, 0, 'a double click sends one copy');
        assert.deepEqual([request.body.channelId, request.body.messageIds, Object.keys(request.body).length], [3, [10], 3], 'the server reads the text itself');
        assert.equal($('chatForwardOverlay').style.display, 'none');
        assert.match(chat.notices.at(-1).text, /Переслано в Кухня/);
    });

    it('repeats a failed send with the same key, so a lost answer makes no second copy', async () => {
        const { chat, $, pick } = await opened([message(10, 10)]);
        chat.route('POST', FORWARD, () => jsonResponse(500, { error: 'x' }));
        await chat.feed.forwardMessage(10);
        pick('Кухня');
        $('chatForwardSend').click();
        await chat.flush();
        assert.equal($('chatForwardOverlay').style.display, 'flex', 'the dialog stays open after a failure');
        $('chatForwardSend').click();
        await chat.flush();
        const keys = chat.sent('POST', FORWARD).map((r) => r.body.clientMessageId);
        assert.equal(keys.length, 2);
        assert.ok(keys[0]);
        assert.equal(keys[0], keys[1]);
    });

    it('keeps the window when the server had to stop halfway, and says why nothing was sent', async () => {
        const { chat, $, pick } = await opened([message(10, 10)]);
        let answer = { sent: [], failed: [{ messageId: 10, code: 'rate_limited' }] };
        chat.route('POST', FORWARD, () => jsonResponse(200, answer));
        await chat.feed.forwardMessage(10);
        pick('Кухня');
        $('chatForwardSend').click();
        await chat.flush();
        assert.equal($('chatForwardOverlay').style.display, 'flex');
        assert.match(chat.notices.at(-1).text, /Забагато повідомлень за хвилину/);
        answer = { sent: [], failed: [{ messageId: 10, code: 'not_found' }] };
        $('chatForwardSend').click();
        await chat.flush();
        assert.match(chat.notices.at(-1).text, /вже видалено/);
        const [first, second] = chat.sent('POST', FORWARD);
        assert.equal(first.body.clientMessageId, second.body.clientMessageId, 'the rest belongs to the same press');
    });

    it('lists recent chats first and filters by name', async () => {
        const { chat, $, targets, pick } = await opened([message(10, 10)]);
        await chat.feed.forwardMessage(10);
        const groups = [...chat.doc.querySelectorAll('.chat-forward-group')];
        assert.deepEqual(groups.map((g) => g.getAttribute('aria-label')), ['Недавні', 'Усі чати']);
        assert.deepEqual([...groups[0].querySelectorAll('button')].map((b) => b.textContent.replace('# ', '')), ['Банкети', 'Зал', 'Каса', 'Склад', 'Аніматори']);
        assert.equal(targets().some((b) => /Канал 1/.test(b.textContent)), false, 'the same chat is not a target');
        pick('Зал');
        $('chatForwardSearch').value = 'кух';
        $('chatForwardSearch').dispatchEvent(new chat.window.Event('input'));
        assert.deepEqual(targets().map((b) => b.textContent), ['# Кухня']);
        assert.equal($('chatForwardSend').disabled, true, 'a hidden chat does not stay chosen');
    });
});

describe('saved messages', () => {
    it('are listed under «Ще» and can be removed there', async () => {
        const { chat, $ } = await opened([message(10, 10)]);
        let saved = [];
        chat.route('GET', /\/bookmarks$/, () => jsonResponse(200, saved));
        chat.route('POST', /\/bookmarks$/, () => {
            saved = [{ id: 4, messageId: 10, seq: 10, content: 'Код від складу', channelId: 1, channelName: 'Канал 1', username: 'colleague', displayName: 'Олена', messageDate: at(1) }];
            return jsonResponse(201, {});
        });
        chat.route('DELETE', /\/bookmarks\/4$/, () => { saved = []; return jsonResponse(200, { success: true }); });

        await chat.feed.bookmarkMessage(10);
        assert.match(chat.notices.at(-1).text, /Збережені/);
        await chat.feed.openSaved();
        await chat.flush();
        assert.match($('chatInfoPanelBody').textContent, /Олена.*Канал 1.*Код від складу/s);
        $('chatInfoPanelBody').querySelector('[data-saved-remove]').click();
        await chat.flush();
        assert.match($('chatInfoPanelBody').textContent, /Немає збережених/);
    });

    it('says so when the message could not be saved', async () => {
        const { chat } = await opened([message(10, 10)]);
        chat.route('POST', /\/bookmarks$/, () => jsonResponse(500, {}));
        await chat.feed.bookmarkMessage(10);
        assert.equal(chat.notices.at(-1).type, 'error');
    });

    it('has its own item in the menu', async () => {
        const { chat } = await opened([]);
        assert.equal(chat.doc.querySelector('[data-chat-more-action="saved"]').textContent, 'Збережені');
    });
});
