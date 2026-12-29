const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const chatSource = read('js/chat-page.js');
const uiSource = read('js/ui.js');
const helpersSource = read('js/chat-ui-helpers.js');
const albumSource = read('js/chat-album.js');
const chatHtml = read('chat.html');

function loadHooks() {
    const dom = new JSDOM('<!doctype html><html><body><div id="mainApp"></div></body></html>', {
        url: 'https://event-genix.test/chat.html',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    const { window } = dom;
    window.__EVENT_GENIX_CHAT_RENDER_TEST__ = true;
    window.SoundEngine = { init() {}, play() {} };
    window.ParkWS = { connect() {}, disconnect() {}, sendChatTyping() {} };
    window.fetch = async () => new window.Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    window.setTimeout = () => 0;
    window.clearTimeout = () => {};
    window.setInterval = () => 0;
    window.clearInterval = () => {};
    window.Notification = { requestPermission: async () => 'denied' };
    window.navigator.serviceWorker = { ready: Promise.resolve({}) };
    window.navigator.mediaDevices = { getUserMedia: async () => { throw new Error('not available'); } };
    const context = dom.getInternalVMContext();
    vm.runInContext(uiSource, context, { filename: 'js/ui.js' });
    vm.runInContext(helpersSource, context, { filename: 'js/chat-ui-helpers.js' });
    vm.runInContext(albumSource, context, { filename: 'js/chat-album.js' });
    vm.runInContext(chatSource, context, { filename: 'js/chat-page.js' });
    return { dom, hooks: window.__chatRenderSafetyHooks };
}

const baseMessage = {
    id: 700, seq: 3, userId: 7, username: 'sender', displayName: 'Sender',
    role: 'manager', createdAt: '2026-12-17T09:00:00.000Z', reactions: []
};

describe('chat UI render fixes', () => {
    it('shows file size on file messages and marks them for forwarding without a caption', () => {
        const { dom, hooks } = loadHooks();
        try {
            const el = hooks.createMessageEl({
                ...baseMessage,
                content: '',
                metadata: { file: { url: '/api/chat/uploads/x', name: 'plan.pdf', size: 2621440 } }
            }, false);
            assert.equal(el.querySelector('.chat-file-size')?.textContent, '2.5 МБ');
            assert.equal(el.dataset.hasFile, '1');
            assert.equal(el.dataset.fileName, 'plan.pdf');

            const small = hooks.createMessageEl({
                ...baseMessage, id: 701,
                content: 'note',
                metadata: { file: { url: '/api/chat/uploads/y', name: 'a.txt', size: 49 } }
            }, false);
            assert.equal(small.querySelector('.chat-file-size')?.textContent, '< 1 КБ');

            const plain = hooks.createMessageEl({ ...baseMessage, id: 702, content: 'hi' }, false);
            assert.equal(plain.dataset.hasFile, undefined);
        } finally {
            dom.window.close();
        }
    });

    it('never renders a literal {label} in messages, replies or list previews', () => {
        const { dom, hooks } = loadHooks();
        try {
            const el = hooks.createMessageEl({
                ...baseMessage,
                content: 'Нове бронювання {label}',
                replyTo: 5,
                replyUsername: 'Other',
                replyContent: 'Квест | {label}',
                metadata: { bookingPreview: { id: 'B-1', date: '2026-12-20', time: '12:00', programName: 'Квест', label: '{label}', status: 'confirmed' } }
            }, false);
            assert.doesNotMatch(el.textContent, /\{label\}/);
            assert.doesNotMatch(el.textContent, /\|\s*$/m);
            assert.equal(el.querySelector('.chat-booking-preview'), null, 'a booking is drawn only by the shared card (js/chat-record-cards.js)');

            const preview = hooks.channelPreviewText({ lastMessageAt: '2026-12-17T09:00:00Z', lastMessageContent: 'Бронь | {label}', lastMessageUsername: 'x' });
            assert.doesNotMatch(preview, /\{label\}/);
            assert.match(preview, /Бронь/);
        } finally {
            dom.window.close();
        }
    });

    it('keeps the chat header split by kind and keeps the summary hidden until the right is confirmed', () => {
        assert.match(chatHtml, /id="chatProfileBtn"[^>]*data-kind-only="dm"/);
        assert.match(chatHtml, /id="chatInfoBtn"[^>]*data-kind-only="channel"/);
        assert.doesNotMatch(chatHtml, /id="chatSummaryBtn"/);
        assert.doesNotMatch(chatHtml, /id="chatStatsBtn"/);
        assert.match(chatHtml, /id="chatMoreSummary"[^>]* hidden>/);
        assert.match(chatHtml, /id="chatMoreBtn"[^>]*aria-haspopup="menu"/);
        assert.match(chatHtml, /data-action="readers"/);
    });

    it('offers pinned messages from the header button alone, in channels and direct chats', () => {
        assert.match(chatHtml, /id="chatPinBtn"/);
        assert.doesNotMatch(chatHtml, /id="chatPinBtn"[^>]*data-kind-only/);
        assert.doesNotMatch(chatHtml, /data-chat-more-action="pins"/);
        assert.doesNotMatch(chatHtml, /data-tab="pinned"|infoTab-pinned|chatPinnedList/);
    });

    it('gives every channel panel tab an icon and a visible label', () => {
        const tabs = [...chatHtml.matchAll(/<button[^>]*class="chat-info-tab[ "][\s\S]*?<\/button>/g)].map((match) => match[0]);
        assert.equal(tabs.length, 3);
        ['Учасники', 'Нотатки', 'Медіа'].forEach((label, i) => {
            assert.match(tabs[i], /<svg[^>]*aria-hidden="true"/);
            assert.ok(tabs[i].includes('<span>' + label + '</span>'), label);
        });
    });

    it('has no channel substitutions left in the chat page, client or route', () => {
        const route = fs.readFileSync(path.join(__dirname, '..', 'routes/chat.js'), 'utf8');
        for (const source of [chatHtml, chatSource, route]) assert.doesNotMatch(source, /substitution/i);
    });
});
