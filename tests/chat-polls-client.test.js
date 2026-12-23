'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const ChatPolls = require('../js/chat-polls');

const chatHtml = fs.readFileSync(path.join(__dirname, '..', 'chat.html'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const ME = 7;

const poll = (patch = {}) => ({
    id: 3, channelId: 1, messageId: 40, question: 'Коли <b>збір</b>?', isAnonymous: false, isClosed: false,
    expiresAt: null, createdBy: 2, totalVoters: 1, myVotes: [],
    options: [{ text: 'О 9', votes: 1, voters: [{ id: 2, name: 'Оля' }] }, { text: 'О 10', votes: 0, voters: [] }],
    ...patch
});

function pollPage(t, answer) {
    const { window } = new JSDOM(chatHtml.replace(/<script[\s\S]*?<\/script>|<link[^>]*>/g, ''));
    const { document } = window;
    globalThis.document = document;
    t.after(() => { delete globalThis.document; });
    const page = { window, calls: [], notices: [], created: [], changes: [], confirmed: true, answer, focusedBack: 0 };
    page.$ = selector => document.querySelector(selector);
    page.overlay = page.$('#chatPollOverlay');
    page.box = document.body.appendChild(document.createElement('div'));
    page.polls = ChatPolls.create({
        overlay: page.overlay,
        getUserId: () => String(ME),
        api: async (method, url, body) => { page.calls.push([method, url, body]); return page.answer(method, url, body); },
        notify: (text, type) => page.notices.push([text, type]),
        confirm: async () => page.confirmed,
        onCreated: message => page.created.push(message),
        onChange: next => page.changes.push(next),
        focusBack: () => { page.focusedBack += 1; }
    });
    page.options = () => Array.from(page.box.querySelectorAll('.chat-poll-option'));
    page.inputs = () => Array.from(page.overlay.querySelectorAll('[data-poll-form-options] input'));
    page.submit = async () => {
        page.overlay.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        await tick(); await tick();
    };
    return page;
}

describe('poll card', () => {
    it('shows the question as text, shares and the names of an open poll', t => {
        const page = pollPage(t);
        page.polls.mount(page.box, poll());
        assert.equal(page.$('.chat-poll-question').textContent, 'Коли <b>збір</b>?');
        assert.equal(page.$('.chat-poll-meta').textContent, 'Опитування · 1 учасник');
        assert.equal(page.options()[0].querySelector('.chat-poll-percent').textContent, '100%');
        assert.equal(page.options()[0].querySelector('.chat-poll-voters').textContent, 'Оля');
        assert.equal(page.$('[data-poll-close]'), null, 'only the author may close');
    });

    it('votes, marks the choice and does not send the same choice twice', async t => {
        const voted = poll({ totalVoters: 2, myVotes: [1] });
        const page = pollPage(t, () => ({ poll: voted }));
        page.polls.mount(page.box, poll());
        page.options()[1].click();
        await tick();
        assert.deepEqual(page.calls, [['POST', '/polls/3/vote', { optionIndex: 1 }]]);
        assert.equal(page.options()[1].getAttribute('aria-pressed'), 'true');
        assert.deepEqual(page.changes, [voted]);
        page.options()[1].click();
        await tick();
        assert.equal(page.calls.length, 1);
    });

    it('after a refused vote says why and shows the poll as the server has it', async t => {
        const page = pollPage(t, method => {
            if (method === 'POST') throw new Error('Опитування закрито');
            return { view: poll({ isClosed: true }) };
        });
        page.polls.mount(page.box, poll());
        page.options()[1].click();
        await tick(); await tick();
        assert.deepEqual(page.notices, [['Опитування закрито', 'error']]);
        assert.ok(page.options().every(option => option.disabled));
    });

    it('takes votes of others live and keeps the own choice of an anonymous poll', t => {
        const page = pollPage(t);
        page.polls.mount(page.box, poll({
            isAnonymous: true, myVotes: [0], options: [{ text: 'Так', votes: 1 }, { text: 'Ні', votes: 0 }]
        }));
        page.polls.onVotes({ pollId: 3, totalVoters: 2, options: [{ text: 'Так', votes: 1 }, { text: 'Ні', votes: 1 }] });
        assert.deepEqual(page.options().map(option => option.getAttribute('aria-pressed')), ['true', 'false']);
        assert.equal(page.options()[1].querySelector('.chat-poll-percent').textContent, '50%');
        assert.equal(page.$('.chat-poll-voters'), null);
        page.polls.onVotes({ pollId: 999, totalVoters: 0, options: [] });
    });

    it('lets the author close the poll after a confirmation', async t => {
        const page = pollPage(t, () => ({ success: true }));
        page.polls.mount(page.box, poll({ createdBy: ME }));
        page.confirmed = false;
        page.$('[data-poll-close]').click();
        await tick();
        assert.equal(page.calls.length, 0);
        page.confirmed = true;
        page.$('[data-poll-close]').click();
        await tick(); await tick();
        assert.deepEqual(page.calls[0].slice(0, 2), ['POST', '/polls/3/close']);
        assert.match(page.$('.chat-poll-meta').textContent, /закрито$/);
        assert.equal(page.$('[data-poll-close]'), null);
    });

    it('stops the voting when the deadline passes on an open page', t => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-23T10:00:00Z') });
        const page = pollPage(t);
        page.polls.mount(page.box, poll({ expiresAt: '2026-12-23T11:00:00Z' }));
        assert.ok(page.options().every(option => !option.disabled));
        t.mock.timers.tick(3600 * 1000 + 100);
        assert.ok(page.options().every(option => option.disabled));
        assert.match(page.$('.chat-poll-meta').textContent, /час вийшов$/);
    });

    it('reads the shown polls again after a lost connection, not the ones that left the page', async t => {
        const page = pollPage(t, () => ({ view: poll({ totalVoters: 5 }) }));
        page.polls.mount(page.box, poll());
        page.polls.mount(page.window.document.createElement('div'), poll({ id: 4 }));
        await page.polls.refreshShown();
        assert.deepEqual(page.calls.map(call => call[1]), ['/polls/3/results']);
        assert.match(page.$('.chat-poll-meta').textContent, /5 учасників/);
    });
});

describe('new poll window', () => {
    it('explains what is missing and sends nothing', async t => {
        const page = pollPage(t);
        page.polls.openForm(1);
        await page.submit();
        assert.match(page.$('[data-poll-form-error]').textContent, /питання/);
        page.$('#chatPollQuestion').value = 'Коли?';
        page.inputs()[0].value = 'Зараз';
        await page.submit();
        assert.match(page.$('[data-poll-form-error]').textContent, /два варіанти/);
        page.inputs()[1].value = 'зараз ';
        await page.submit();
        assert.match(page.$('[data-poll-form-error]').textContent, /повторюються/);
        assert.equal(page.calls.length, 0);
    });

    it('sends the poll to the chat it was opened in, then closes', async t => {
        const message = { id: 41, channelId: 1, poll: poll() };
        const page = pollPage(t, () => ({ message }));
        page.polls.openForm(1);
        page.$('#chatPollQuestion').value = ' Коли? ';
        page.$('[data-poll-form-add]').click();
        ['Зараз', '', 'Потім'].forEach((text, index) => { page.inputs()[index].value = text; });
        page.$('#chatPollDeadline').value = '1440';
        page.overlay.querySelector('[name="anonymous"]').checked = true;
        await page.submit();
        assert.deepEqual(page.calls, [['POST', '/channels/1/poll', {
            question: 'Коли?', options: ['Зараз', 'Потім'], isAnonymous: true, expiresInMinutes: 1440
        }]]);
        assert.deepEqual(page.created, [message]);
        assert.equal(page.overlay.style.display, 'none');
        assert.equal(page.focusedBack, 1);
    });

    it('keeps what was typed when the server refuses', async t => {
        const page = pollPage(t, () => { throw new Error('Немає зв’язку'); });
        page.polls.openForm(1);
        page.$('#chatPollQuestion').value = 'Коли?';
        page.inputs().forEach((input, index) => { input.value = 'Варіант ' + index; });
        await page.submit();
        assert.equal(page.$('[data-poll-form-error]').textContent, 'Немає зв’язку');
        assert.notEqual(page.overlay.style.display, 'none');
        assert.equal(page.$('#chatPollQuestion').value, 'Коли?');
        assert.equal(page.overlay.querySelector('[type="submit"]').disabled, false);
    });

    it('offers at most ten options', t => {
        const page = pollPage(t);
        page.polls.openForm(1);
        for (let i = 0; i < 12; i += 1) page.$('[data-poll-form-add]').click();
        assert.equal(page.inputs().length, ChatPolls.OPTIONS_MAX);
        assert.equal(page.$('[data-poll-form-add]').hidden, true);
    });
});
