'use strict';

// The conversation list in the real chat page: order, pinning, what is listed, the archive
// button, the new-channel form and member selection. Requests are answered from a fixture.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SOURCES = ['js/ui.js', 'js/chat-outbox.js', 'js/chat-history-cache.js', 'js/chat-ui-helpers.js', 'js/chat-page.js'].map((file) => [file, read(file)]);
// The real page markup, without its scripts: labels and fields are checked as people see them.
const PAGE = read('chat.html').replace(/<script\b[\s\S]*?<\/script>/g, '');
const ME = 5;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const at = (minute) => new Date(Date.UTC(2026, 11, 18, 10, minute)).toISOString();
const channel = (id, extra = {}) => ({
    id, name: 'Канал ' + id, type: 'public', isDm: false, listed: true, pinned: false, canManage: true,
    unreadCount: 0, lastReadSeq: 0, ...extra
});

async function flush(rounds = 25) {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function loadChat() {
    const dom = new JSDOM(PAGE, { url: 'https://event-genix.test/chat', runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const requests = [];
    const routes = [];
    const notices = [];
    const confirms = [];
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
    window.scrollTo = () => {};
    window.HTMLElement.prototype.scrollIntoView = () => {};
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {}, isConnected() { return true; }, joinChannel() {}, leaveChannel() {} };
    window.Audio = function AudioStub() { return { load() {}, play() { return Promise.resolve(); }, pause() {}, cloneNode() { return this; } }; };
    window.fetch = async (url, opts) => {
        const request = { url: String(url).replace(/^https:\/\/event-genix\.test/, ''), method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const route = routes.find((r) => r.method === request.method && r.pattern.test(request.url));
        return route ? route.handler(request) : json(200, {});
    };
    window.setTimeout = (fn, ms) => { if (!(ms >= 1000)) Promise.resolve().then(fn); return 0; };
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.requestAnimationFrame = (fn) => { Promise.resolve().then(() => fn(0)); return 0; };
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}), addEventListener() {} };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };
    const context = dom.getInternalVMContext();
    for (const [filename, source] of SOURCES) vm.runInContext(source, context, { filename });
    window.showNotification = (text, type) => notices.push({ text, type });
    const confirm = { answer: true };
    window.confirmModal = async (text, options) => { confirms.push({ text, options }); return confirm.answer; };

    routes.push({ method: 'GET', pattern: /\/messages(\?|$)/, handler: () => json(200, []) });

    const hooks = window.__chatRenderSafetyHooks;
    await hooks.reliableSend.setSession(ME, null);
    const doc = window.document;
    return {
        window, doc, requests, notices, confirms, confirm,
        hooks: hooks.receive,
        byId: (id) => doc.getElementById(id),
        route(method, pattern, handler) { routes.unshift({ method, pattern, handler }); },
        rows: () => [...doc.querySelectorAll('#chatChannelsList .chat-channel-item')].map((el) => Number(el.dataset.channelId)),
        row: (id) => doc.querySelector('#chatChannelsList .chat-channel-item[data-channel-id="' + id + '"]'),
        async list(channels) {
            this.route('GET', /\/api\/chat\/channels$/, () => json(200, channels));
            assert.equal(await this.hooks.refreshChannelList(), true);
        },
        type(el, text) { el.value = text; el.dispatchEvent(new window.Event('input', { bubbles: true })); },
        incoming(channelId, id, minute) {
            hooks.receive.handleChatEvent({
                eventType: 'chat:message',
                payload: { channelId, message: { id, seq: id, channelId, userId: 9, username: 'colleague', content: 'Нове', contentType: 'text', createdAt: at(minute) } }
            });
        }
    };
}

describe('chat list order and pinning', () => {
    it('a new message lifts a personal chat above the channels', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(4) }), channel(3, { isDm: true, name: 'Оля', lastMessageAt: at(1) })]);
        assert.deepEqual(chat.rows(), [1, 2, 3]);
        chat.incoming(3, 50, 9);
        await flush();
        assert.deepEqual(chat.rows(), [3, 1, 2]);
    });

    it('a pinned chat stays on top while other chats get new messages', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(1), pinned: true }), channel(3, { lastMessageAt: at(4) })]);
        assert.deepEqual(chat.rows(), [2, 1, 3]);
        chat.incoming(3, 51, 9);
        await flush();
        assert.deepEqual(chat.rows(), [2, 3, 1]);
    });

    it('the pin button saves the choice without opening the chat', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(1) })]);
        chat.route('PUT', /\/channels\/2\/list-pin$/, (request) => json(200, { pinned: request.body.pinned }));
        const before = chat.requests.length;
        chat.row(2).querySelector('.chat-channel-pin').click();
        await flush();
        assert.deepEqual(chat.requests.slice(before).map((r) => [r.method, r.url, r.body]), [['PUT', '/api/chat/channels/2/list-pin', { pinned: true }]]);
        assert.deepEqual(chat.rows(), [2, 1]);
        assert.equal(chat.row(2).querySelector('.chat-channel-pin').getAttribute('aria-pressed'), 'true');
    });

    it('shows a stored channel photo only for a shared chat and restores initials on removal', async () => {
        const chat = await loadChat();
        const avatarUrl = 'data:image/webp;base64,YQ==';
        await chat.list([channel(1, { avatarUrl }), channel(2, { avatarUrl, isDm: true }), channel(3, { avatarUrl: 'https://example.invalid/' })]);
        assert.equal(chat.row(1).querySelector('.chat-channel-photo').src, avatarUrl);
        assert.ok(!chat.row(2).querySelector('.chat-channel-photo'));
        assert.ok(!chat.row(3).querySelector('.chat-channel-photo'));
        await chat.list([channel(1, { avatarUrl: null })]);
        assert.equal(chat.row(1).querySelector('.chat-channel-icon').textContent.trim(), 'К');
    });

    it('a failed pin leaves the order as it was and says so', async () => {
        const chat = await loadChat();
        await chat.list([channel(1, { lastMessageAt: at(5) }), channel(2, { lastMessageAt: at(1) })]);
        chat.route('PUT', /list-pin$/, () => json(500, { error: 'down' }));
        chat.row(2).querySelector('.chat-channel-pin').click();
        await flush();
        assert.deepEqual(chat.rows(), [1, 2]);
        assert.ok(chat.notices.some((n) => n.type === 'error' && /закріпити/.test(n.text)));
    });

    it('shows exactly the chats the server lists', async () => {
        const chat = await loadChat();
        await chat.list([channel(1), channel(2, { type: 'assistant', listed: false, unreadCount: 1 })]);
        assert.deepEqual(chat.rows(), [1]);
    });
});

const person = (id, displayName) => ({ id, username: 'user' + id, displayName });
const PEOPLE = [person(ME, 'Я сам'), ...['Анна', 'Арсен', 'Алла', 'Андрій', 'Аліна', 'Артем', 'Антон', 'Анжела', 'Ада', 'Борис'].map((name, i) => person(20 + i, name)),
    { id: 90, username: 'guardian', displayName: 'Guardian' }];
const DEPARTMENTS = [
    { key: 'cafe', label: 'Кафе', parentKey: null, userIds: [20, 21, 22] },
    { key: 'cafe/kitchen', label: 'Кухня', parentKey: 'cafe', userIds: [20, 21] }
];

async function withPanel(chat, extra = {}) {
    await chat.list([channel(1, { name: 'Зміна', ...extra })]);
    chat.route('GET', /\/channels\/1\/members$/, () => json(200, [PEOPLE[0], PEOPLE[1]]));
    await chat.hooks.selectChannel(chat.hooks.channels()[0]);
    await flush();
    chat.byId('chatInfoBtn').click();
    await flush();
}

async function withPeople(chat) {
    chat.route('GET', /\/api\/chat\/users$/, () => json(200, PEOPLE));
    chat.route('GET', /\/api\/chat\/departments$/, () => json(200, DEPARTMENTS));
    chat.route('POST', /\/api\/chat\/channels$/, (request) => json(200, channel(70, { name: request.body.name })));
}

const options = (root) => [...root.querySelectorAll('.chat-member-option')];
const checkedNames = (root) => options(root).filter((el) => el.getAttribute('aria-checked') === 'true').map((el) => el.querySelector('.chat-member-option-name').textContent);
const addedTo = (chat, id) => chat.requests.filter((r) => r.method === 'POST' && r.url === '/api/chat/channels/' + id + '/members').map((r) => r.body.userId);
const tool = (root, text) => [...root.querySelectorAll('button')].find((el) => el.textContent.startsWith(text));

describe('archiving from the channel panel', () => {
    it('offers one button that says how to bring the channel back', async () => {
        const chat = await loadChat();
        await withPanel(chat);
        const zone = chat.doc.querySelector('.chat-info-danger');
        assert.deepEqual([...zone.querySelectorAll('button')].map((el) => el.textContent), ['Архівувати']);
        assert.match(zone.textContent, /Повернути його можна кнопкою «Архів»/);

        chat.confirm.answer = false;
        zone.querySelector('button').click();
        await flush();
        assert.match(chat.confirms[0].text, /Зміна.*канал можна буде відновити/);
        assert.equal(chat.requests.some((r) => r.method === 'PATCH' || r.method === 'DELETE'), false);

        chat.confirm.answer = true;
        zone.querySelector('button').click();
        await flush();
        assert.deepEqual(chat.requests.filter((r) => r.method === 'PATCH' || r.method === 'DELETE').map((r) => [r.method, r.url, r.body]),
            [['PATCH', '/api/chat/channels/1', { isArchived: true }]]);
    });
});

describe('channel name field', () => {
    it('the create button carries a visible name', async () => {
        const chat = await loadChat();
        assert.equal(chat.byId('chatNewChannel').textContent.trim(), 'Новий канал');
    });

    it('an empty name shows a hint and creates nothing', async () => {
        const chat = await loadChat();
        await withPeople(chat);
        chat.byId('chatNewChannel').click();
        await flush();
        chat.type(chat.byId('chatNewChannelName'), '   ');
        chat.byId('chatNewChannelCreate').click();
        await flush();
        const hint = chat.byId('chatNewChannelNameHint');
        assert.equal(hint.textContent, 'Введи назву каналу');
        assert.equal(chat.byId('chatNewChannelName').getAttribute('aria-invalid'), 'true');
        assert.equal(chat.requests.some((r) => r.method === 'POST'), false);
        chat.type(chat.byId('chatNewChannelName'), 'Кухня');
        assert.equal(hint.textContent, '');
    });

    it('counts characters in the form and in the panel', async () => {
        const chat = await loadChat();
        const name = chat.byId('chatNewChannelName');
        chat.type(name, 'Нова команда');
        assert.equal(chat.byId('chatNewChannelNameCount').textContent, '12 з 40');
        chat.type(name, 'я'.repeat(40));
        assert.equal(chat.byId('chatNewChannelNameCount').textContent, '40 з 40');
        assert.equal(name.maxLength, 40);

        await withPanel(chat);
        assert.equal(chat.byId('_infoPanelNameCount').textContent, '5 з 40');
        assert.equal(chat.byId('_infoPanelName').maxLength, 40);
        chat.type(chat.byId('_infoPanelName'), '');
        chat.byId('_infoPanelSave').click();
        await flush();
        assert.equal(chat.byId('_infoPanelNameHint').textContent, 'Введи назву каналу');
        assert.equal(chat.requests.some((r) => r.method === 'PATCH' || r.method === 'PUT'), false);
    });
});

describe('member selection', () => {
    it('lists everyone found and keeps chosen people visible with a check mark', async () => {
        const chat = await loadChat();
        await withPeople(chat);
        chat.byId('chatNewChannel').click();
        await flush();
        const list = chat.byId('chatNewChannelMemberList');
        assert.equal(options(list).length, 10, 'neither the author nor the bot is offered');
        chat.type(chat.byId('chatNewChannelMemberSearch'), 'а');
        assert.equal(options(list).length, 9);
        options(list)[1].click();
        assert.equal(options(list).length, 9);
        assert.deepEqual(checkedNames(list), ['Арсен']);
        options(list)[1].click();
        assert.deepEqual(checkedNames(list), []);
    });

    it('«Додати відділ» picks the whole department for a new channel', async () => {
        const chat = await loadChat();
        await withPeople(chat);
        chat.byId('chatNewChannel').click();
        await flush();
        const tools = chat.byId('chatNewChannelMembers');
        tool(tools, 'Додати відділ').click();
        await flush();
        assert.deepEqual([...tools.querySelectorAll('[data-department]')].map((el) => el.textContent), ['Кафе · 3', 'Кухня · 2']);
        tool(tools, 'Кухня').click();
        assert.deepEqual(checkedNames(chat.byId('chatNewChannelMemberList')), ['Анна', 'Арсен']);
        chat.type(chat.byId('chatNewChannelName'), 'Кухня');
        chat.byId('chatNewChannelCreate').click();
        await flush(60);
        assert.deepEqual(addedTo(chat, 70), [20, 21]);
    });

    it('«Додати всіх» in «Учасники» adds everybody who is not there yet and reports refusals', async () => {
        const chat = await loadChat();
        await withPeople(chat);
        await withPanel(chat);
        chat.route('POST', /\/channels\/1\/members$/, (request) => (request.body.userId === 25 ? json(403, { error: 'no' }) : json(200, { success: true })));
        chat.byId('chatAddMemberBtn').click();
        await flush();
        const list = chat.byId('chatAddMemberList');
        const submit = chat.byId('chatAddMemberSubmit');
        assert.equal(options(list).length, 9, 'Анна is a member already');
        assert.equal(submit.disabled, true);
        tool(chat.byId('chatAddMemberPicker'), 'Додати всіх').click();
        assert.equal(submit.textContent, 'Додати: 9');
        submit.click();
        await flush(120);
        assert.deepEqual(addedTo(chat, 1), [21, 22, 23, 24, 25, 26, 27, 28, 29]);
        assert.ok(chat.notices.some((n) => n.type === 'error' && n.text === 'Не вдалося додати людей: 1 з 9'));
        assert.equal(chat.byId('chatAddMemberOverlay').style.display, 'none');
    });

    it('a failed people list says so and is asked for again next time', async () => {
        const chat = await loadChat();
        await withPeople(chat);
        chat.route('GET', /\/api\/chat\/users$/, () => json(500, { error: 'down' }));
        chat.byId('chatNewChannel').click();
        await flush();
        const list = chat.byId('chatNewChannelMemberList');
        assert.match(list.textContent, /Не вдалося завантажити людей/);
        chat.route('GET', /\/api\/chat\/users$/, () => json(200, PEOPLE));
        chat.byId('chatNewChannel').click();
        await flush();
        assert.equal(options(list).length, 10);
    });
});
