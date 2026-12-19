'use strict';

// Package 3, items 18 and 19: the «Нотатки» tab and the «Архів» panel in a browser-like page.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const ChatNotes = require('../js/chat-notes');
const ChatArchive = require('../js/chat-archive');
const { NOTE_TEXT_MAX } = require('../services/channelNotes');

const tick = () => new Promise(resolve => setImmediate(resolve));
const httpError = status => Object.assign(new Error('HTTP ' + status), { status });

function notesPage(answer) {
    const { window } = new JSDOM('<!doctype html><body><div id="root"></div></body>');
    window.Element.prototype.scrollIntoView = () => {};
    const page = { window, channelId: 1, open: true, calls: [], notices: [], copied: [], answer, confirmed: true };
    page.$ = selector => window.document.querySelector(selector);
    page.ui = ChatNotes.create({
        root: page.$('#root'),
        getChannelId: () => page.channelId,
        isOpen: () => page.open,
        api: async (method, url, body) => { page.calls.push([method, url, body]); return page.answer(method, url, body); },
        notify: (text, type) => page.notices.push([text, type]),
        confirm: async () => page.confirmed,
        copy: text => page.copied.push(text)
    });
    page.type = text => {
        page.$('#chatNoteText').value = text;
        page.$('#chatNoteText').dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    page.submit = async () => {
        page.$('.chat-note-editor').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
        await tick(); await tick();
    };
    page.escape = () => {
        const event = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        (window.document.activeElement || page.$('#root')).dispatchEvent(event);
    };
    return page;
}

const NOTE = { id: 5, text: 'Текст', visibility: 'private', isOwn: true, createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z' };

describe('notes tab', () => {
    it('shows the same limit as the server and never sends a longer text', async () => {
        assert.equal(ChatNotes.TEXT_MAX, NOTE_TEXT_MAX);
        const page = notesPage(() => []);
        await page.ui.load();
        page.$('[data-note-add]').click();
        page.type('я'.repeat(NOTE_TEXT_MAX + 1));
        await page.submit();
        assert.match(page.$('#chatNoteError').textContent, /4001 із 4000/);
        assert.equal(page.calls.filter(call => call[0] === 'POST').length, 0);
        assert.equal(page.$('#chatNoteText').value.length, NOTE_TEXT_MAX + 1);
    });

    it('escapes note text and author', () => {
        const html = ChatNotes.noteCardHtml({ ...NOTE, isOwn: false, text: '<img src=x onerror=1>', authorName: '<b>x</b>' }, true);
        assert.doesNotMatch(html, /<img|<b>/);
        assert.doesNotMatch(html, /data-note-action="(edit|delete)"/);
    });

    it('a failed save keeps the text, also after the person opens another chat', async () => {
        const page = notesPage(method => { if (method === 'POST') throw httpError(500); return []; });
        await page.ui.load();
        page.$('[data-note-add]').click();
        page.type('Не загубити');
        await page.submit();
        assert.equal(page.$('#chatNoteText').value, 'Не загубити');
        assert.match(page.$('#chatNoteError').textContent, /не збережено/);
        page.channelId = 2;
        await page.ui.load();
        assert.equal(page.$('.chat-note-editor'), null, 'the draft stays in its own chat');
        page.channelId = 1;
        await page.ui.load();
        assert.equal(page.$('#chatNoteText').value, 'Не загубити');
    });

    it('Escape keeps the draft, «Скасувати» drops it', async () => {
        const page = notesPage(() => []);
        await page.ui.load();
        page.$('[data-note-add]').click();
        page.type('Чернетка');
        page.escape();
        assert.equal(page.$('.chat-note-editor'), null);
        page.$('[data-note-add]').click();
        assert.equal(page.$('#chatNoteText').value, 'Чернетка');
        page.$('[data-note-cancel]').click();
        page.$('[data-note-add]').click();
        assert.equal(page.$('#chatNoteText').value, '');
    });

    it('a live event re-reads only the open chat; a short network failure keeps the list', async () => {
        const page = notesPage(() => [NOTE]);
        await page.ui.load();
        page.ui.onNoteEvent({ channelId: 2, noteId: 5, action: 'updated' });
        await tick();
        assert.equal(page.calls.length, 1);
        page.answer = () => [{ ...NOTE, text: 'Оновлено' }];
        page.ui.onNoteEvent({ channelId: 1, noteId: 5, action: 'updated' });
        await tick(); await tick();
        assert.equal(page.$('.chat-note-text').textContent, 'Оновлено');
        page.answer = () => { throw new Error('offline'); };
        page.ui.refreshIfOpen();
        await tick(); await tick();
        assert.equal(page.$('.chat-note-text').textContent, 'Оновлено');
        page.answer = () => { throw httpError(403); };
        page.ui.refreshIfOpen();
        await tick(); await tick();
        assert.equal(page.$('.chat-note-text'), null, 'lost access removes the notes from the screen');
    });

    it('an answer for the previous chat does not replace the current one', async () => {
        let finishFirst;
        const page = notesPage((method, url) => url.endsWith('=1')
            ? new Promise(resolve => { finishFirst = resolve; }) : [{ ...NOTE, text: 'Другий чат' }]);
        page.ui.load();
        await tick();
        page.channelId = 2;
        await page.ui.load();
        finishFirst([{ ...NOTE, text: 'Перший чат' }]);
        await tick(); await tick();
        assert.equal(page.$('.chat-note-text').textContent, 'Другий чат');
    });
});

describe('archive panel', () => {
    const CHANNELS = [{ id: 7, name: 'Ялинки <b>', description: 'Свята', canRestore: true }, { id: 8, name: 'Кімната', canRestore: false }];

    it('searches by name and description and offers restore only where the server allows it', () => {
        assert.deepEqual(ChatArchive.filterChannels(CHANNELS, ' СВЯТА ').map(c => c.id), [7]);
        const html = ChatArchive.listHtml(CHANNELS, '', null);
        assert.match(html, /data-archive-restore="7"/);
        assert.doesNotMatch(html, /data-archive-restore="8"|<b>/);
    });

    it('one restore at a time, and a refusal shows the reason of the server', async () => {
        const { window } = new JSDOM('<!doctype html><body><div id="body"></div></body>');
        const body = window.document.getElementById('body');
        const calls = []; const notices = []; const restored = [];
        let refuse = true;
        const ui = ChatArchive.create({
            api: async (method, url) => {
                calls.push(method + ' ' + url);
                if (method === 'GET') return CHANNELS;
                if (refuse) throw Object.assign(httpError(409), { message: 'Замість цього каналу вже працює новий.' });
                return { success: true, restored: true };
            },
            notify: (text, type) => notices.push([type, text]),
            confirm: async () => true,
            onRestored: id => restored.push(Number(id))
        });
        await ui.open(body);
        await tick();
        body.querySelector('[data-archive-restore="7"]').click();
        body.querySelector('[data-archive-restore="7"]')?.click();
        for (let i = 0; i < 4; i += 1) await tick();
        assert.equal(calls.filter(call => call.startsWith('POST')).length, 1);
        assert.ok(notices.some(([type, text]) => type === 'error' && text.includes('вже працює новий')), JSON.stringify(notices));
        refuse = false;
        body.querySelector('[data-archive-restore="7"]').click();
        for (let i = 0; i < 4; i += 1) await tick();
        assert.deepEqual(restored, [7]);
    });
});

it('no chat button promises an irreversible deletion that the server does not do', () => {
    const page = fs.readFileSync(path.join(__dirname, '../js/chat-page.js'), 'utf8');
    assert.doesNotMatch(page, /Видалити канал|Канал видалено|Це незворотньо/);
});
