'use strict';

// What a person sees while the chat loads: gaps after a lost connection, switching
// between chats before they finish loading, and long histories.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadChat, jsonResponse, message, channel, ME } = require('./helpers/chat-page-harness');

const ids = (chat) => [...chat.doc.querySelectorAll('#chatMessages .chat-message')].map((el) => el.dataset.messageId);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const feed = (from, to, extra) => range(from, to).map((n) => message(n, n, extra));
const live = (chat, msg) => chat.receive.handleChatEvent({ eventType: 'chat:message', payload: { message: msg } });
const changes = (messages, extra = {}) => jsonResponse(200, {
    messages, changed: [], cursor: '2026-12-17 10:05:00.000', hasMore: false, ...extra
});
function hold() {
    let release;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release };
}

test('a live message after a reconnect does not hide the ones lost before it', async () => {
    const chat = loadChat();
    await chat.ready;
    const ch = channel(7);
    await chat.open(ch, feed(1, 3));
    live(chat, message(6, 6)); // the connection is back, 4 and 5 were sent while it was down
    chat.route('GET', /\/channels\/7\/changes\?/, (req) => {
        const after = Number(/afterSeq=(\d+)/.exec(req.url)[1]);
        return changes(feed(1, 6).filter((m) => m.seq > after));
    });
    chat.route('GET', /\/channels$/, [ch]);
    await chat.receive.catchUp();
    await chat.flush();
    assert.deepEqual(ids(chat), ['1', '2', '3', '4', '5', '6'], 'all messages, in order');
});

test('a live message that overtakes the catch-up answer stays in order', async () => {
    const chat = loadChat();
    await chat.ready;
    const ch = channel(7);
    await chat.open(ch, feed(1, 2));
    const gate = hold();
    chat.route('GET', /\/channels$/, [ch]);
    chat.route('GET', /\/channels\/7\/changes\?/, async () => {
        await gate.promise;
        return changes(feed(3, 4));
    });
    const running = chat.receive.catchUp();
    await chat.flush();
    live(chat, message(5, 5));
    gate.release();
    await running;
    await chat.flush();
    assert.deepEqual(ids(chat), ['1', '2', '3', '4', '5']);
    // The next catch-up starts from the last message without a gap before it.
    await chat.receive.catchUp();
    const last = chat.sent('GET', /\/changes\?/).pop();
    assert.match(last.url, /afterSeq=5/);
});

test('a message edited or deleted while it waited behind a gap shows its last state', async () => {
    const chat = loadChat();
    await chat.ready;
    const ch = channel(7);
    await chat.open(ch, feed(1, 2));
    live(chat, message(4, 4));
    chat.route('GET', /\/channels$/, [ch]);
    chat.route('GET', /\/channels\/7\/changes\?/, () => changes([
        message(3, 3), message(4, 4, { content: 'Виправлено', editedAt: '2026-12-17T10:04:00Z' })
    ]));
    await chat.receive.catchUp();
    assert.deepEqual(ids(chat), ['1', '2', '3', '4']);
    assert.match(chat.bubble(4).querySelector('.chat-bubble-content').textContent, /Виправлено/);
});

test('a message from another day gets its own date divider when it lands above', async () => {
    const chat = loadChat();
    await chat.ready;
    await chat.open(channel(7), [message(1, 1, { createdAt: '2026-12-15T10:00:00Z' })]);
    live(chat, message(3, 3, { createdAt: '2026-12-17T10:00:00Z' }));
    live(chat, message(2, 2, { createdAt: '2026-12-16T10:00:00Z' }));
    const rows = [...chat.doc.querySelectorAll('#chatMessages > .chat-message, #chatMessages > .chat-date-divider')]
        .map((el) => el.dataset.messageId || el.dataset.day);
    assert.deepEqual(rows, ['2026-12-15', '1', '2026-12-16', '2', '2026-12-17', '3']);
});

test('pins and the read mark of a chat left while it loaded stay out of the next one', async () => {
    const chat = loadChat();
    await chat.ready;
    const a = channel(7, { unreadCount: 3 });
    const b = channel(8);
    chat.receive.setChannels([a, b]);
    chat.serve(a, feed(101, 103));
    chat.serve(b, [message(801, 1, { channelId: 8 }), message(802, 2, { channelId: 8 })]);
    const gate = hold();
    chat.route('GET', /\/channels\/7\/pinned/, async () => {
        await gate.promise;
        return jsonResponse(200, [message(101, 101, { pinned: true, content: 'Чужий закріп' })]);
    });
    chat.route('GET', /\/channels\/8\/pinned/, []);
    const first = chat.receive.selectChannel(a);
    await chat.flush();
    await chat.receive.selectChannel(b);
    await chat.flush();
    gate.release();
    await first;
    await chat.flush();
    assert.doesNotMatch(chat.doc.body.textContent, /Чужий закріп/);
    assert.equal(chat.sent('PUT', /\/channels\/7\/read/).length, 0, 'the chat nobody saw is not read');
    assert.equal(a.unreadCount, 3);
    assert.equal(chat.receive.pendingReadSeq() > 2, false, 'the read mark does not jump ahead');
});

test('going away and back while a chat loads ignores the first, late answer', async () => {
    const chat = loadChat();
    await chat.ready;
    const a = channel(7);
    const b = channel(8);
    chat.receive.setChannels([a, b]);
    chat.serve(a, []);
    chat.serve(b, [message(801, 1, { channelId: 8 })]);
    const gate = hold();
    let calls = 0;
    chat.route('GET', /\/channels\/7\/messages$/, async () => {
        calls += 1;
        if (calls === 1) { await gate.promise; return jsonResponse(200, feed(1, 2)); }
        return jsonResponse(200, feed(1, 3));
    });
    const first = chat.receive.selectChannel(a);
    await chat.flush();
    await chat.receive.selectChannel(b);
    await chat.receive.selectChannel(a);
    gate.release();
    await first;
    await chat.flush();
    assert.deepEqual(ids(chat), ['1', '2', '3']);
});

test('older messages of one chat never land in another', async () => {
    const chat = loadChat();
    await chat.ready;
    const a = channel(7);
    const b = channel(8);
    chat.receive.setChannels([a, b]);
    chat.serve(a, feed(31, 40));
    chat.serve(b, range(61, 62).map((n) => message(800 + n, n, { channelId: 8 })));
    await chat.receive.selectChannel(a);
    const gate = hold();
    chat.route('GET', /\/channels\/7\/messages\?before=/, async () => { await gate.promise; return jsonResponse(200, feed(21, 30)); });
    chat.route('GET', /\/channels\/8\/messages\?before=/, () => jsonResponse(200, [message(860, 60, { channelId: 8 })]));
    const stale = chat.feed.loadOlder();
    await chat.flush();
    await chat.receive.selectChannel(b);
    await chat.flush();
    await chat.feed.loadOlder();
    gate.release();
    await stale;
    await chat.flush();
    assert.deepEqual(ids(chat), ['860', '861', '862'], 'the new chat loads its own history at once');
});

test('read receipts of the chat just left do not tick the messages of the open one', async () => {
    const chat = loadChat();
    await chat.ready;
    const a = channel(7);
    const b = channel(8);
    chat.receive.setChannels([a, b]);
    chat.serve(a, feed(1, 2));
    chat.serve(b, [message(801, 1, { channelId: 8, userId: ME })]);
    const gate = hold();
    chat.route('GET', /\/channels\/7\/read-receipts/, async () => {
        await gate.promise;
        return jsonResponse(200, [{ userId: 9, lastReadSeq: 99 }]);
    });
    await chat.receive.selectChannel(a);
    await chat.receive.selectChannel(b);
    gate.release();
    await chat.flush();
    assert.equal(chat.bubble(801).querySelector('.chat-read-check').classList.contains('read'), false);
});

test('after old rows leave the screen, scrolling up loads them again without a hole', async () => {
    const chat = loadChat();
    await chat.ready;
    const ch = channel(7);
    await chat.open(ch, feed(1000, 1495));
    range(1496, 1510).forEach((n) => live(chat, message(n, n)));
    const first = Number(ids(chat)[0]);
    assert.ok(first > 1000, 'the oldest rows were put away');
    assert.ok(chat.doc.querySelector('#chatMessages').firstElementChild.classList.contains('chat-date-divider'),
        'the first row still shows its day');
    chat.route('GET', /\/channels\/7\/messages\?before=/, (req) => {
        const before = Number(/before=(\d+)/.exec(req.url)[1]);
        return jsonResponse(200, feed(before - 30, before - 1));
    });
    await chat.feed.loadOlder();
    const seqs = ids(chat).map(Number);
    assert.deepEqual(seqs, range(first - 30, 1510));
});

test('a history request that never answers is given up and can be repeated', async () => {
    const chat = loadChat();
    await chat.ready;
    const ch = channel(7);
    await chat.open(ch, feed(31, 40));
    let signal = null;
    chat.route('GET', /\/channels\/7\/messages\?before=/, (req) => new Promise((_, reject) => {
        signal = req.signal;
        req.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const stuck = chat.feed.loadOlder();
    await chat.flush();
    chat.timers.splice(0).filter((t) => t.ms >= 10000).forEach((t) => t.fn());
    await stuck;
    assert.ok(signal && signal.aborted, 'the stuck request is stopped');
    chat.route('GET', /\/channels\/7\/messages\?before=/, () => jsonResponse(200, feed(21, 30)));
    await chat.feed.loadOlder();
    assert.equal(ids(chat).length, 20);
});

test('a chat that does not answer in time says so', async () => {
    const chat = loadChat();
    await chat.ready;
    const ch = channel(7);
    chat.serve(ch, []);
    chat.receive.setChannels([ch]);
    chat.route('GET', /\/channels\/7\/messages$/, (req) => new Promise((_, reject) => {
        if (req.signal) req.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    chat.receive.selectChannel(ch);
    await chat.flush();
    chat.timers.splice(0).filter((t) => t.ms >= 10000).forEach((t) => t.fn());
    await chat.flush();
    assert.match(chat.doc.getElementById('chatDialogState').textContent, /Сервер довго не відповідає/);
});

test('the open quote follows an edit of the original message', async () => {
    const chat = loadChat();
    await chat.ready;
    await chat.open(channel(7), feed(1, 2));
    chat.feed.reply(1);
    const quote = () => chat.doc.getElementById('chatReplyContent').textContent;
    assert.match(quote(), /Повідомлення 1/);
    chat.receive.handleChatEvent({
        eventType: 'chat:edit',
        payload: { channelId: 7, message: message(1, 1, { content: 'Новий текст', editedAt: '2026-12-17T11:00:00Z' }) }
    });
    assert.equal(quote(), 'Новий текст');
    chat.receive.handleChatEvent({
        eventType: 'chat:edit',
        payload: { channelId: 7, message: message(2, 2, { content: 'Інше', editedAt: '2026-12-17T11:00:00Z' }) }
    });
    assert.equal(quote(), 'Новий текст', 'another message leaves the quote alone');
});

test('a new message repaints only its own row of the chat list', async () => {
    const chat = loadChat();
    await chat.ready;
    const list = [channel(7), channel(8, { lastMessageAt: '2026-12-17T09:00:00Z', lastMessageContent: 'а' }),
        channel(9, { lastMessageAt: '2026-12-17T08:00:00Z', lastMessageContent: 'б' })];
    chat.receive.setChannels(list);
    await chat.open(list[0], feed(1, 1));
    const row = (id) => chat.doc.querySelector('.chat-channel-item[data-channel-id="' + id + '"]');
    const before = { 8: row(8), 9: row(9) };
    live(chat, message(900, 5, { channelId: 9, content: 'щойно' }));
    await chat.flush();
    assert.equal(row(8), before[8], 'an unchanged row is the same element');
    assert.match(row(9).textContent, /щойно/);
    assert.match(row(9).querySelector('.chat-channel-badge').textContent, /1/);
    const order = [...chat.doc.querySelectorAll('.chat-channel-item')].map((el) => el.dataset.channelId);
    assert.ok(order.indexOf('9') < order.indexOf('8'), 'the newest conversation moved up');
});

test('the chat list and thread replies show Kyiv time, whatever the device clock', async () => {
    const chat = loadChat();
    await chat.ready;
    const at = new Date();
    at.setUTCMinutes(at.getUTCMinutes() - 1);
    const kyiv = at.toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
    const RealDate = chat.window.Date;
    // The device stands in another time zone.
    RealDate.prototype.toLocaleTimeString = () => '99:99';
    RealDate.prototype.toDateString = () => 'той самий день';
    const ch = channel(7, { lastMessageAt: at.toISOString(), lastMessageContent: 'а' });
    chat.receive.setChannels([ch]);
    await chat.open(ch, []);
    chat.receive.setChannels([ch]);
    chat.route('GET', /\/channels$/, [ch]);
    await chat.receive.refreshChannelList();
    const shown = chat.doc.querySelector('.chat-channel-time').textContent;
    assert.ok(shown === kyiv || /\d+ \S+/.test(shown), shown);
    assert.notEqual(shown, '99:99');
});

test('a sticker offers no reaction and no task on hover', async () => {
    const chat = loadChat();
    await chat.ready;
    await chat.open(channel(7), [
        message(1, 1, { contentType: 'sticker', content: 'Стікер «Привіт»', metadata: { catalogId: 'x' } }), message(2, 2)
    ]);
    const actions = (id) => [...chat.bubble(id).querySelectorAll('.chat-msg-actions [data-action]')].map((b) => b.dataset.action);
    assert.deepEqual(actions(1).filter((a) => ['react', 'ai-task'].includes(a)), []);
    assert.ok(actions(1).includes('reply'));
    assert.ok(actions(2).includes('react'));
});

test('a failed member list is not taken for everybody in the park', async () => {
    const chat = loadChat();
    await chat.ready;
    await chat.open(channel(7), feed(1, 1));
    chat.route('GET', /\/channels\/7\/members$/, () => Promise.reject(new Error('немає зв’язку')));
    chat.doc.getElementById('chatInfoBtn').click();
    await chat.flush();
    const panel = chat.doc.getElementById('chatInfoPanel');
    assert.match(panel.textContent, /Не вдалося завантажити учасників/);
    assert.equal(panel.querySelector('#chatAddMemberBtn'), null);
    assert.doesNotMatch(panel.textContent, /Увімкнути модерацію/);
});

test('older messages that did not load say so and wait for the button', async () => {
    const chat = loadChat();
    await chat.ready;
    await chat.open(channel(7), feed(31, 40));
    const row = () => chat.doc.getElementById('chatOlderState');
    const answer = hold();
    let asked = 0;
    chat.route('GET', /\/channels\/7\/messages\?before=/, () => { asked += 1; return answer.promise; });
    const first = chat.feed.loadOlder();
    await chat.flush();
    assert.match(row().textContent, /Завантажуємо/);
    answer.release(jsonResponse(500, { error: 'помилка' }));
    await first;
    assert.equal(row().getAttribute('role'), 'alert');
    const container = chat.doc.getElementById('chatMessages');
    container.scrollTop = 0;
    container.dispatchEvent(new chat.window.Event('scroll'));
    await chat.flush();
    assert.equal(asked, 1, 'scrolling does not repeat a failed request');
    assert.equal(ids(chat).length, 10);

    chat.route('GET', /\/channels\/7\/messages\?before=/, () => jsonResponse(200, feed(21, 30)));
    row().querySelector('button').click();
    await chat.flush();
    assert.equal(row(), null);
    assert.deepEqual(ids(chat), range(21, 40).map(String));
});

test('a refused moderator action gives the button back and says why', async () => {
    const chat = loadChat();
    await chat.ready;
    chat.receive.setAdmin(true);
    const actions = [{ action: 'watch', label: 'Спостерігати' }];
    await chat.open(channel(7), feed(1, 1, { metadata: { actions } }));
    const button = chat.doc.querySelector('.guardian-action-btn');
    chat.route('POST', /\/guardian\/action$/, () => jsonResponse(403, { error: 'Немає прав' }));
    button.click();
    assert.equal(button.disabled, true);
    await chat.flush();
    assert.equal(button.textContent, 'Спостерігати');
    assert.equal(button.disabled, false);
    assert.equal(chat.notices.at(-1).text, 'Немає прав');

    chat.route('POST', /\/guardian\/action$/, () => Promise.reject(new Error('offline')));
    button.click();
    await chat.flush();
    assert.equal(button.disabled, false);
    assert.match(chat.notices.at(-1).text, /Не вдалося виконати дію/);
});

test('templates that did not load are asked for again on the next slash', async () => {
    let asked = 0;
    const chat = loadChat({ early: [{ method: 'GET', pattern: /\/templates$/, handler: () => {
        asked += 1;
        return asked < 3 ? jsonResponse(500, {}) : jsonResponse(200, [{ shortcut: 'адреса', content: 'Парк' }]);
    } }] });
    await chat.ready;
    await chat.open(channel(7), feed(1, 1));
    const input = chat.doc.getElementById('chatInput');
    const type = async (text) => {
        input.value = text;
        input.dispatchEvent(new chat.window.Event('input'));
        await chat.flush();
    };
    const before = asked;
    assert.equal(before, 1);
    await type('/');
    assert.match(chat.notices.at(-1).text, /Шаблони не завантажилися/);
    await type('/а');
    assert.equal(asked, 2, 'not on every letter');
    await type('/');
    assert.equal(asked, 3);
    assert.match(chat.doc.querySelector('.chat-slash-popup').textContent, /адреса/);
});

test('a late list from the first push cannot reopen the chat after the second tap', async () => {
    const chat = loadChat();
    await chat.ready;
    const a = channel(7);
    const b = channel(8, { unreadCount: 1 });
    chat.route('GET', /\/guardian\/mutes\/active$/, []);
    await chat.open(a, [message(701, 1)]);
    chat.serve(b, [message(801, 1, { channelId: 8 })]);
    // The foreground refresh omitted the still visible chat. Its tap must look it up.
    chat.receive.setChannels([b]);
    const gate = hold();
    chat.route('GET', /\/channels$/, async () => {
        await gate.promise;
        return jsonResponse(200, [a, channel(8, { unreadCount: 1 })]);
    });
    const tap = channelId => chat.window.dispatchEvent(new chat.window.CustomEvent('crm:push-open-chat', {
        cancelable: true, detail: { channelId }
    }));
    tap(7);
    await chat.flush();
    assert.equal(chat.sent('GET', /\/channels$/).length, 1);
    tap(8);
    await chat.flush();
    assert.deepEqual(ids(chat), ['801']);
    gate.release();
    await chat.flush();
    assert.deepEqual(ids(chat), ['801']);
    assert.equal(new URL(chat.window.location.href).searchParams.get('channelId'), '8');
    assert.equal(chat.receive.channels().find(ch => ch.id === 8).unreadCount, 0);
    assert.equal(chat.sent('GET', /\/channels\/7\/messages$/).length, 1);
});
