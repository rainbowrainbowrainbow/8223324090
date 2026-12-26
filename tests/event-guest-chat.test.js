'use strict';

require('./helpers/forbid-real-db');

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { JSDOM } = require('jsdom');
const ChatGuests = require('../js/chat-guests');
const guests = require('../services/eventGuestChat');
const { isPublicApiRequest } = require('../middleware/apiAuthBoundary');
const { guestChatPage } = require('../middleware/guestChatPage');
const { resolveCapability } = require('../services/accountAccessPolicy');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const tick = async () => { for (let i = 0; i < 6; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const EVENT = { id: 7, name: 'Подія', type: 'booking', isDm: false };
const invite = (id, state, guestName = null) => ({ id, state, guestName, termDays: 7, expiresAt: '2031-01-08T10:00:00Z' });

function managerPage(t, { invites = [], allowed = true, answer = null } = {}) {
    const { window } = new JSDOM(`<!doctype html><body><button id="chatGuestsHeaderBtn" hidden><span data-guests-count></span></button></body>`, { url: 'https://crm.example.test/chat', pretendToBeVisual: true });
    const proto = window.HTMLDialogElement.prototype;
    proto.showModal = function () { this.open = true; };
    proto.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')); };
    const polls = [];
    const realInterval = global.setInterval;
    global.setInterval = fn => { polls.push(fn); return realInterval(() => {}, 1 << 30); };
    t.after(() => { global.setInterval = realInterval; });
    const page = { window, invites, calls: [], $: selector => window.document.querySelector(selector) };
    page.reload = async () => { polls.forEach(fn => fn()); await tick(); };
    global.canAccess = action => allowed && action === 'chat.channels.manage';
    page.ui = ChatGuests.create({
        document: window.document,
        api: async (method, url, body) => {
            page.calls.push([method, url, body]);
            const custom = answer && answer(method, url, body);
            if (custom) return custom;
            if (method === 'GET' && url.endsWith('/invites')) return { terms: [1, 7, 30], invites: page.invites };
            if (method === 'GET') return { messages: [] };
            if (url.endsWith('/invites')) {
                page.invites = [invite(99, 'unused')].concat(page.invites);
                return { invite: page.invites[0], token: 'T'.repeat(43) };
            }
            return {};
        }
    });
    t.after(() => {
        page.ui.watch(null);
        const dialog = page.$('dialog');
        if (dialog?.open) dialog.close();
        delete global.canAccess;
        window.close();
    });
    return page;
}

describe('guest credentials', () => {
    it('accepts only a full random token and stores only its hash', () => {
        assert.equal(guests.isToken('A'.repeat(43)), true);
        for (const bad of [null, undefined, '', 'A'.repeat(42), 'A'.repeat(44), 'A'.repeat(42) + '%', ['A'.repeat(43)], {}]) assert.equal(guests.isToken(bad), false);
        assert.match(guests.hashToken('A'.repeat(43)), /^[0-9a-f]{64}$/);
    });

    it('cleans names and messages', () => {
        assert.equal(guests.cleanName('  Олена   Т. '), 'Олена Т.');
        for (const bad of ['', 'x', ' ', 'x'.repeat(61), 5, null, {}]) assert.equal(guests.cleanName(bad), null);
        // A guest cannot pass for staff, and cannot join under a blank-looking name.
        assert.equal(guests.cleanName('Олена · команда свята'), 'Олена команда свята');
        for (const blank of ['\u3164\u3164', '\u00AD\u00AD', '..', '\u{E0041}\u{E0042}']) assert.equal(guests.cleanName(blank), null);
        for (const bad of ['', '  ', 'x'.repeat(2001), 5, null, {}]) assert.equal(guests.cleanText(bad), null);
    });

    it('never writes or reads the internal chat', () => {
        for (const file of ['services/eventGuestChat.js', 'services/eventGuestStream.js', 'routes/guest-chat.js']) {
            assert.doesNotMatch(read(file).replace(/\/\*[\s\S]*?\*\//g, ''), /chat_messages|chat_channel_members|req\.user|websocket/i, file);
        }
    });

    it('opens exactly five guest endpoints without a CRM session', () => {
        const open = [['POST', '/guest-chat/join'], ['GET', '/guest-chat/5/me'], ['GET', '/guest-chat/5/messages'], ['POST', '/guest-chat/5/messages'], ['GET', '/guest-chat/5/stream']];
        const isPublic = (method, url) => Boolean(isPublicApiRequest({ method, path: url, originalUrl: '/api' + url, url }));
        for (const [method, url] of open) assert.equal(isPublic(method, url), true, url);
        for (const [method, url] of [['GET', '/guest-chat/join'], ['DELETE', '/guest-chat/5/messages'], ['GET', '/guest-chat/0/me'], ['GET', '/guest-chat/5/messages/1'],
            ['GET', '/event-guest-chat/5/invites'], ['POST', '/event-guest-chat/5/invites'], ['GET', '/chat/channels']]) assert.equal(isPublic(method, url), false, url);
    });

    it('keeps the invite right with the people who already manage chats', () => {
        // docs/access-decisions/ACCESS-2026-12-26-chat-guests.md
        const allowed = role => resolveCapability({ id: 1, role, businessContexts: ['event_genix'] }, 'chat.channels.manage', { type: 'action' }).allowed;
        assert.equal(allowed('creator'), true);
        assert.equal(allowed('waiter'), false);
    });
});

describe('guest page', () => {
    it('has no inline code and is sent with a strict policy', async t => {
        assert.doesNotMatch(read('guest-chat.html'), /<script(?![^>]*src=)|\son[a-z]+=|\sstyle=/);
        assert.doesNotMatch(read('js/guest-chat.js'), /innerHTML|insertAdjacentHTML|localStorage|sessionStorage/);
        const app = express();
        app.get('/guest-chat', guestChatPage('guest-chat.html'));
        const server = app.listen(0, '127.0.0.1');
        t.after(() => server.close());
        await new Promise(resolve => server.once('listening', resolve));
        const page = await fetch(`http://127.0.0.1:${server.address().port}/guest-chat`);
        assert.equal(page.status, 200);
        assert.match(page.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/);
        assert.equal(page.headers.get('x-frame-options'), 'DENY');
    });
});

describe('guest manager dialog', () => {
    it('shows the button only for an event chat and only to a manager', t => {
        const page = managerPage(t);
        const button = page.$('#chatGuestsHeaderBtn');
        page.ui.watch(EVENT);
        assert.equal(button.hidden, false);
        page.ui.watch({ id: 8, name: 'Команда' });
        assert.equal(button.hidden, true);
        const other = managerPage(t, { allowed: false });
        other.ui.watch(EVENT);
        assert.equal(other.$('#chatGuestsHeaderBtn').hidden, true);
        other.ui.open(EVENT);
        assert.equal(other.$('dialog'), null);
        assert.equal(other.calls.length, 0);
    });

    it('creates a link for the chosen term and shows it once', async t => {
        const page = managerPage(t);
        page.ui.open(EVENT);
        await tick();
        page.$('[name="chatGuestTerm"][value="30"]').checked = true;
        page.$('[data-guests-new]').dispatchEvent(new page.window.Event('submit', { cancelable: true, bubbles: true }));
        await tick();
        assert.deepEqual(page.calls.find(call => call[0] === 'POST'), ['POST', '/api/event-guest-chat/7/invites', { termDays: 30 }]);
        assert.equal(page.$('#chatGuestsLinkInput').value, 'https://crm.example.test/guest-chat#k=' + 'T'.repeat(43));
        page.$('[data-guest-action="close"]').click();
        page.ui.open(EVENT);
        assert.equal(page.$('#chatGuestsLinkInput').value, '');
        assert.equal(page.$('[data-guests-link]').hidden, true);
    });

    it('hides the link as soon as somebody has used it', async t => {
        const page = managerPage(t);
        page.ui.open(EVENT);
        await tick();
        page.$('[data-guests-new]').dispatchEvent(new page.window.Event('submit', { cancelable: true, bubbles: true }));
        await tick();
        assert.equal(page.$('[data-guests-link]').hidden, false);
        page.invites = [invite(99, 'pending', 'Олена'), invite(98, 'pending', 'Ігор')];
        await page.reload();
        assert.equal(page.$('[data-guests-link]').hidden, true);
        assert.equal(page.$('#chatGuestsLinkInput').value, '');
    });

    it('admits at once but asks before ending access', async t => {
        const page = managerPage(t, { invites: [invite(3, 'pending', 'Олена'), invite(4, 'confirmed', 'Ігор')] });
        page.ui.watch(EVENT);
        await tick();
        assert.equal(page.$('[data-guests-count]').textContent, '1');
        page.ui.open(EVENT);
        await tick();
        page.$('[data-guest-action="confirm"][data-id="3"]').click();
        await tick();
        const posts = () => page.calls.filter(call => call[0] === 'POST').map(call => call[1]);
        assert.deepEqual(posts(), ['/api/event-guest-chat/7/invites/3/confirm']);
        page.$('[data-guest-action="ask"][data-id="4"]').click();
        assert.equal(posts().length, 1);
        page.$('[data-guest-action="revoke"][data-id="4"]').click();
        await tick();
        assert.equal(posts()[1], '/api/event-guest-chat/7/invites/4/revoke');
    });

    it('escapes everything a guest typed', () => {
        const evil = '<img src=x onerror=alert(1)>"\'';
        const { window } = new JSDOM('<body></body>');
        window.document.body.innerHTML = ChatGuests.listHtml([invite(1, 'pending', evil), invite(2, 'revoked', evil)], null) +
            ChatGuests.messageHtml({ id: 1, name: evil, kind: 'guest', own: false, text: evil, at: '2031-01-01T10:00:00Z' });
        assert.equal(window.document.querySelector('img'), null);
        assert.equal(window.document.querySelector('.chat-guests-who strong').textContent, evil);
        window.close();
    });
});
