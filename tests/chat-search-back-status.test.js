// Search in one conversation, Escape/Back over open panels, and the person's own status.
// Runs js/chat-page.js against the real chat.html markup.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const SCRIPTS = ['js/ui.js', 'js/chat-outbox.js', 'js/chat-history-cache.js', 'js/chat-composer.js', 'js/chat-layers.js', 'js/chat-ui-helpers.js', 'js/chat-page.js'];
const BODY = read('chat.html').replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<link\b[^>]*>/gi, '');

const ME = 5;
const OTHER = 9;
const DM = { id: 7, name: 'Марія Тестова', type: 'dm', isDm: true, dmOtherUserId: OTHER, unreadCount: 0, lastReadSeq: 0 };
const GROUP = { id: 8, name: 'Аніматори', type: 'public', unreadCount: 0, lastReadSeq: 0 };
const USERS = [
    { id: ME, username: 'me', displayName: 'Я Тестовий', chatStatus: null },
    { id: OTHER, username: 'maria', displayName: 'Марія Тестова', chatStatus: 'Перерва' }
];
const message = (id, seq, extra = {}) => ({
    id, seq, channelId: 7, userId: OTHER, username: 'maria', displayName: 'Марія Тестова', content: 'Текст ' + id,
    contentType: 'text', createdAt: new Date(Date.UTC(2026, 11, 17, 10, 0, seq)).toISOString(), ...extra
});
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadChat(messages = [message(1, 1), message(2, 2)], current = DM) {
    const dom = new JSDOM(BODY, { url: 'https://event-genix.test/chat.html', runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    const doc = window.document;
    const requests = [];
    const routes = [
        { method: 'GET', pattern: /\/api\/chat\/users$/, handler: () => [200, USERS] },
        { method: 'GET', pattern: /\/channels\/\d+\/messages$/, handler: () => [200, messages] }
    ];
    doc.hasFocus = () => true;
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {}, isConnected: () => true, joinChannel() {}, leaveChannel() {} };
    window.Audio = function AudioStub() { return { volume: 0, load() {}, cloneNode() { return this; }, play: () => Promise.resolve(), pause() {} }; };
    window.fetch = async (url, opts) => {
        const request = { url: String(url), method: (opts && opts.method) || 'GET', body: opts && opts.body ? JSON.parse(opts.body) : null };
        requests.push(request);
        const route = routes.find((r) => r.method === request.method && r.pattern.test(request.url));
        const [status, body] = route ? await route.handler(request) : [200, {}];
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    };
    // Short waits run at once, long ones (polling, highlights) never.
    window.setTimeout = (fn, ms) => { if (!(ms >= 1000)) Promise.resolve().then(fn); return 1; };
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
    window.Element.prototype.scrollIntoView = function scrollIntoView() {};
    // jsdom draws nothing; an element counts as drawn unless it or a parent is hidden.
    window.Element.prototype.getClientRects = function getClientRects() {
        for (let el = this; el; el = el.parentElement) if (el.hidden || el.style.display === 'none') return [];
        return [{}];
    };
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}), addEventListener() {} };

    const context = dom.getInternalVMContext();
    SCRIPTS.forEach((file) => vm.runInContext(read(file), context, { filename: file }));
    window.showNotification = () => {};
    const hooks = window.__chatRenderSafetyHooks;
    await hooks.reliableSend.setSession(ME, null, { pilot: true, features: { offlineHistory: true } });
    hooks.receive.setChannels([DM, GROUP]);
    hooks.receive.setUsers(USERS.map((user) => ({ ...user }))); // the page changes them in place
    await hooks.receive.selectChannel(current);
    await wait();
    const $ = (selector) => doc.querySelector(selector);
    return {
        window, doc, $, requests,
        route(method, pattern, handler) { routes.unshift({ method, pattern, handler }); },
        event(eventType, payload) { hooks.receive.handleChatEvent({ eventType, payload }); },
        select: (channel) => hooks.receive.selectChannel(channel),
        searches: () => requests.filter((r) => /\/search\?/.test(r.url)).map((r) => new URL(r.url, 'https://x').searchParams),
        async type(text) {
            $('#chatSearchMsgInput').value = text;
            $('#chatSearchMsgInput').dispatchEvent(new window.Event('input', { bubbles: true }));
            await wait();
        },
        async click(selector) { $(selector).click(); await wait(); },
        async key(key) {
            doc.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            await wait();
        },
        async back() { window.history.back(); await wait(60); },
        status: () => $('.chat-search-status').textContent,
        hits: () => Array.from(doc.querySelectorAll('.chat-search-result-item')),
        action: (label) => Array.from(doc.querySelectorAll('.chat-search-action')).find((b) => b.textContent === label)
    };
}

describe('a direct message is not called a channel', () => {
    it('in the empty state', async () => {
        const dm = await loadChat([]);
        assert.match(dm.$('#chatMessagesArea').textContent, /Напишіть перше повідомлення(?! в цьому каналі)/);
        assert.doesNotMatch(dm.$('#chatMessages').textContent, /канал/i);
        const group = await loadChat([], GROUP);
        assert.match(group.$('#chatMessagesArea').textContent, /Напишіть перше повідомлення в цьому каналі\./);
    });

    it('and the header offers the profile of the other person', async () => {
        const chat = await loadChat();
        assert.equal(chat.$('#chatProfileBtn').dataset.kindOnly, 'dm');
        assert.equal(chat.$('#chatSearchMsgInput').placeholder, 'Пошук у цій розмові');
    });
});

describe('search', () => {
    it('asks the server about this conversation only', async () => {
        const chat = await loadChat();
        chat.route('GET', /\/search\?/, () => [200, [message(1, 1, { content: 'Торт <b>із</b> вишнею' })]]);
        await chat.click('#chatSearchMsgBtn');
        await chat.type('вишн');
        const asked = chat.searches();
        assert.equal(asked.length, 1);
        assert.equal(asked[0].get('channel_id'), '7');
        assert.equal(asked[0].get('q'), 'вишн');
        assert.equal(chat.status(), 'У цій розмові: 1 збіг.');
        assert.equal(chat.$('.chat-search-result-text mark').textContent, 'вишн');
        assert.equal(chat.$('.chat-search-result-text b'), null, 'message text is escaped');
    });

    it('looks in all chats only after the explicit button', async () => {
        const chat = await loadChat();
        chat.route('GET', /\/search\?/, () => [200, [message(50, 9, { channelId: 8, content: 'торт' })]]);
        await chat.click('#chatSearchMsgBtn');
        await chat.type('торт');
        chat.action('Шукати в усіх моїх чатах').click();
        await wait();
        const asked = chat.searches();
        assert.deepEqual(asked.map((p) => p.has('channel_id')), [true, false]);
        assert.match(chat.$('.chat-search-result-meta').textContent, /^Аніматори · /);
        assert.ok(chat.action('Шукати лише в цій розмові'));
    });

    it('ignores the late answer to an older query', async () => {
        const chat = await loadChat();
        let answerOld;
        chat.route('GET', /\/search\?/, () => [200, [message(2, 2, { content: 'нове' })]]);
        chat.route('GET', /\/search\?q=%D1%81/, () => new Promise((resolve) => { answerOld = () => resolve([200, [message(1, 1, { content: 'старе' })]]); }));
        await chat.click('#chatSearchMsgBtn');
        await chat.type('старе');
        assert.equal(chat.status(), 'Шукаємо…');
        await chat.type('нове');
        answerOld();
        await wait();
        assert.deepEqual(chat.hits().map((b) => b.querySelector('mark').textContent), ['нове']);
    });

    it('shows short, empty, failed and full answers', async () => {
        const chat = await loadChat();
        let answer = [200, []];
        chat.route('GET', /\/search\?/, () => answer);
        await chat.click('#chatSearchMsgBtn');
        await chat.type('а');
        assert.equal(chat.status(), 'Введіть щонайменше 2 символи.');
        assert.equal(chat.searches().length, 0);
        await chat.type('аб');
        assert.equal(chat.status(), 'У цій розмові нічого не знайдено.');
        answer = [500, { error: 'x' }];
        await chat.type('абв');
        assert.match(chat.status(), /^Не вдалося виконати пошук/);
        answer = [200, Array.from({ length: 50 }, (_, i) => message(100 + i, 100 + i, { content: 'абв' }))];
        chat.action('Повторити').click();
        await wait();
        assert.match(chat.status(), /показано 50 найновіших збігів/);
        assert.equal(chat.$('#chatSearchMsgCount').textContent, '50+');
    });

    it('opens a hit from the old history and from another chat', async () => {
        const chat = await loadChat([message(60, 60)]);
        chat.route('GET', /\/messages\?.*before/, () => [200, [message(3, 3)]]);
        chat.route('GET', /\/search\?/, () => [200, [message(3, 3)]]);
        await chat.click('#chatSearchMsgBtn');
        await chat.type('Текст');
        chat.hits()[0].click();
        await wait(60);
        assert.equal(chat.doc.activeElement.dataset.messageId, '3', 'loaded and focused');
        assert.equal(chat.$('#chatSearchResults').hidden, true);

        chat.route('GET', /\/channels\/8\/messages$/, () => [200, [message(50, 9, { channelId: 8 })]]);
        chat.route('GET', /\/search\?/, () => [200, [message(50, 9, { channelId: 8 })]]);
        await chat.type('Текст');
        chat.action('Шукати в усіх моїх чатах').click();
        await wait();
        chat.hits()[0].click();
        await wait(60);
        assert.equal(chat.$('#chatHeaderName').textContent, 'Аніматори');
        assert.equal(chat.doc.activeElement.dataset.messageId, '50');
    });

    it('closes when another conversation is opened', async () => {
        const chat = await loadChat();
        await chat.click('#chatSearchMsgBtn');
        await chat.select(GROUP);
        assert.equal(chat.$('#chatSearchBar').style.display, 'none');
        assert.equal(chat.$('#chatSearchMsgBtn').getAttribute('aria-expanded'), 'false');
    });
});

describe('Escape and Back', () => {
    for (const way of ['Escape', 'Back']) {
        it(way + ' closes only the top panel, keeps the draft and returns the focus', async () => {
            const chat = await loadChat();
            const close = () => (way === 'Escape' ? chat.key('Escape') : chat.back());
            chat.$('#chatInput').value = 'Недописане';
            await chat.click('#chatSearchMsgBtn');
            await chat.click('#chatStatusBtn');
            assert.equal(chat.window.history.length, 2);

            await close();
            assert.equal(chat.$('#chatStatusPicker').style.display, 'none');
            assert.notEqual(chat.$('#chatSearchBar').style.display, 'none');
            assert.equal(chat.doc.activeElement.id, 'chatStatusBtn');

            await close();
            assert.equal(chat.$('#chatSearchBar').style.display, 'none');
            assert.equal(chat.doc.activeElement.id, 'chatSearchMsgBtn');
            assert.equal(chat.$('#chatInput').value, 'Недописане');
            await wait(60);
            assert.equal(chat.window.history.state, null, 'nothing open: the next Back leaves the page');
        });
    }
});

describe('status', () => {
    it('recovers a missed clear and own change after reconnect without writing anything', async () => {
        const chat = await loadChat();
        chat.route('GET', /\/chat\/users$/, () => [200, [
            { id: ME, chatStatus: 'На святі' }, { id: OTHER, chatStatus: null }
        ]]);
        chat.requests.length = 0;
        chat.window.dispatchEvent(new chat.window.CustomEvent('wsStatusChange', { detail: { connected: true } }));
        await wait();
        assert.equal(chat.$('#chatHeaderStatus').textContent, '');
        assert.equal(chat.$('#chatMyStatus').textContent, 'На святі');
        assert.equal(chat.requests.filter(r => r.url.endsWith('/users')).length, 1);
        assert.ok(!chat.requests.some(r => r.url.endsWith('/status')));
    });

    it('keeps a newer event and a local save over a delayed snapshot', async () => {
        const chat = await loadChat();
        let finish;
        chat.route('GET', /\/chat\/users$/, () => new Promise(resolve => { finish = resolve; }));
        chat.window.dispatchEvent(new chat.window.Event('online'));
        await wait();
        chat.event('user:status', { userId: OTHER, status: 'На дзвінку' });
        await chat.window._setUserStatus('', 'На святі');
        finish([200, USERS]);
        await wait();
        assert.equal(chat.$('#chatHeaderStatus').textContent, 'На дзвінку');
        assert.equal(chat.$('#chatMyStatus').textContent, 'На святі');
    });

    it('keeps the current status on a failed read and accepts the next snapshot', async () => {
        const chat = await loadChat();
        chat.route('GET', /\/chat\/users$/, () => [503, {}]);
        chat.window.dispatchEvent(new chat.window.Event('online'));
        await wait();
        assert.equal(chat.$('#chatHeaderStatus').textContent, 'Перерва');
        chat.route('GET', /\/chat\/users$/, () => [200, [{ id: OTHER, chatStatus: 'На святі' }]]);
        chat.window.dispatchEvent(new chat.window.Event('online'));
        await wait();
        assert.equal(chat.$('#chatHeaderStatus').textContent, 'На святі');
    });

    it('is chosen from the own avatar and told to screen readers', async () => {
        const chat = await loadChat();
        const button = chat.$('#chatStatusBtn');
        await chat.click('#chatStatusBtn');
        assert.equal(button.getAttribute('aria-expanded'), 'true');
        assert.equal(chat.doc.activeElement.textContent, 'На святі');
        await chat.key('ArrowDown');
        assert.equal(chat.doc.activeElement.textContent, 'Перерва');
        // the menu items call this from chat.html; jsdom does not run inline handlers here
        assert.match(chat.doc.activeElement.getAttribute('onclick'), /_setUserStatus\('☕','Перерва'\)/);
        await chat.window._setUserStatus('☕', 'Перерва');
        const saved = chat.requests.find((r) => r.method === 'PATCH' && /\/users\/me\/status$/.test(r.url));
        assert.equal(saved.body.status, 'Перерва');
        assert.equal(chat.$('#chatMyStatus').textContent, 'Перерва');
        assert.match(button.getAttribute('aria-label'), /Перерва/);
        assert.equal(saved.body.until, null);
        assert.equal(chat.$('#chatStatusPicker [aria-checked="true"]').textContent, 'Перерва');
        assert.equal(chat.doc.activeElement, button);
    });

    it('can be set for a time, and every opening of the menu starts without a limit', async () => {
        const chat = await loadChat();
        await chat.click('#chatStatusBtn');
        await chat.click('[data-status-for="60"]');
        assert.notEqual(chat.$('#chatStatusPicker').style.display, 'none', 'the menu waits for the status itself');
        assert.equal(chat.$('[data-status-for="60"]').getAttribute('aria-checked'), 'true');
        const before = Date.now();
        await chat.window._setUserStatus('☕', 'Перерва');
        const saved = chat.requests.find((r) => r.method === 'PATCH' && /\/users\/me\/status$/.test(r.url));
        const minutes = (new Date(saved.body.until) - before) / 60000;
        assert.ok(minutes >= 60 && minutes < 61, String(minutes));
        assert.match(chat.$('#chatMyStatus').textContent, /^Перерва · до /);
        await chat.click('#chatStatusBtn');
        assert.equal(chat.$('[data-status-for][aria-checked="true"]').dataset.statusFor, 'always');
    });

    it('«Перекур» ends after 15 minutes, unless another time was chosen', async () => {
        const chat = await loadChat();
        const option = [...chat.doc.querySelectorAll('#chatStatusPicker .chat-status-option')].find((o) => o.textContent === 'Перекур');
        const args = option.getAttribute('onclick').match(/'([^']*)'/g).map((a) => a.slice(1, -1));
        const minutesOf = async () => {
            const before = Date.now();
            await chat.window._setUserStatus(...args);
            const saved = chat.requests.filter((r) => r.method === 'PATCH' && /\/users\/me\/status$/.test(r.url)).at(-1);
            assert.equal(saved.body.status, 'Перекур');
            return Math.floor((new Date(saved.body.until) - before) / 60000);
        };
        await chat.click('#chatStatusBtn');
        assert.equal(await minutesOf(), 15);
        assert.match(chat.$('#chatMyStatus').textContent, /^Перекур · до /);
        assert.equal(option.getAttribute('aria-checked'), 'true');
        await chat.click('#chatStatusBtn');
        await chat.click('[data-status-for="30"]');
        assert.equal(await minutesOf(), 30);
    });

    it('that has an end leaves the page by itself', async () => {
        const chat = await loadChat();
        chat.event('user:status', { userId: OTHER, status: 'На дзвінку', until: new Date(Date.now() + 80).toISOString() });
        assert.match(chat.$('#chatHeaderStatus').textContent, /^На дзвінку · до /);
        await wait(250);
        assert.equal(chat.$('#chatHeaderStatus').textContent, '');
    });

    it('that ends while it is being painted still leaves the page', async () => {
        const chat = await loadChat();
        const { window } = chat;
        const RealDate = window.Date;
        const end = RealDate.now() + 60000;
        const realSetTimeout = window.setTimeout;
        const delays = [];
        let now = end - 1;
        window.Date = class extends RealDate {
            constructor(...args) { super(...(args.length ? args : [now])); }
            static now() { return now; }
        };
        // The label is painted a millisecond before the end; the timer is set after it.
        const label = chat.$('#chatHeaderStatus');
        const text = Object.getOwnPropertyDescriptor(window.Node.prototype, 'textContent');
        Object.defineProperty(label, 'textContent', {
            configurable: true,
            get() { return text.get.call(this); },
            set(value) { text.set.call(this, value); now = end + 1; }
        });
        window.setTimeout = (fn, ms) => { delays.push(ms); return realSetTimeout(fn, ms); };
        chat.event('user:status', { userId: OTHER, status: 'На дзвінку', until: new RealDate(end).toISOString() });
        await wait(30);
        assert.equal(label.textContent, '');
        assert.ok(delays.length < 10, 'the page does not wake up again and again');
    });

    it('of the other person stands beside the name, apart from presence', async () => {
        const chat = await loadChat();
        assert.equal(chat.$('#chatHeaderStatus').textContent, 'Перерва');
        assert.doesNotMatch(chat.$('#chatHeaderDesc').textContent, /Перерва/);
        chat.event('user:status', { userId: OTHER, status: 'На дзвінку' });
        assert.equal(chat.$('#chatHeaderStatus').textContent, 'На дзвінку');
        await chat.select(GROUP);
        assert.equal(chat.$('#chatHeaderStatus').textContent, '');
    });
});
