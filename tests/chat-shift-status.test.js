'use strict';

// "On shift / not on shift" in the chat, and the way from a colleague's card to CRM pages.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadChatShiftStatus } = require('../services/chatShiftStatus');
const { loadChat } = require('./helpers/chat-page-harness');

const NOW = new Date('2026-12-23T10:00:00Z'); // 12:00 in Kyiv
const shift = (staffId, date, start, end) => ({ staff_id: staffId, shift_date: date, shift_start: start, shift_end: end, segments: [] });

test('the server tells only yes or no, and only about people with one staff card', async () => {
    const calls = [];
    const db = { query: async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [
            shift(41, '2026-12-23', '10:00', '20:00'),
            shift(42, '2026-12-23', '15:00', '20:00'),
            shift(44, '2026-12-22', '22:00', '06:00')
        ] };
    } };
    const participants = new Map([
        [1, { staffIds: [41] }], [2, { staffIds: [42] }], [3, { staffIds: [43] }],
        [4, { staffIds: [44] }], [5, { staffIds: [] }], [6, {}]
    ]);
    assert.deepEqual(await loadChatShiftStatus(db, participants, NOW), { 1: true, 2: false, 3: false, 4: false });
    assert.deepEqual(calls[0].params, ['2026-12-23', '2026-12-22', [41, 42, 43, 44], 'event_genix']);
    assert.match(calls[0].sql, /ss\.status IN \('working', 'remote'\)\s+AND COALESCE\(ss\.business_context/);

    const night = new Date('2026-12-23T01:00:00Z'); // 03:00 in Kyiv, yesterday's night shift goes on
    assert.equal((await loadChatShiftStatus(db, participants, night))[4], true);
});

test('nobody with a staff card means no query', async () => {
    const db = { query: async () => assert.fail('no query expected') };
    assert.deepEqual(await loadChatShiftStatus(db, new Map([[5, { staffIds: [] }]]), NOW), {});
});

const DM = { id: 7, name: 'Олена', type: 'direct', isDm: true, dmOtherUserId: 9, unreadCount: 0, lastReadSeq: 0 };
const PROFILE = { id: 9, username: 'olena', displayName: 'Олена', role: 'animator', joinedAt: '2026-01-01T00:00:00Z' };

async function openDm(before = () => {}) {
    const chat = loadChat();
    await chat.ready;
    before(chat.window);
    chat.route('GET', /\/api\/chat\/users\/9\/profile$/, PROFILE);
    await chat.open(DM);
    return chat;
}

async function openCard(chat) {
    chat.doc.getElementById('chatProfileBtn').click();
    await chat.flush();
}

test('the header and the card show the shift, and a person without a card has no mark', async () => {
    const chat = await openDm();
    const desc = chat.doc.getElementById('chatHeaderDesc');
    assert.equal(desc.textContent, '', 'nothing known yet');
    await openCard(chat);
    const mark = chat.doc.querySelector('#chatInfoPanelBody [data-shift-user="9"]');
    assert.equal(mark.hidden, true);

    chat.route('GET', /\/api\/chat\/on-shift$/, { onShift: { 9: true } });
    chat.window.Date.now = () => Date.now() + 10 * 60 * 1000;
    chat.doc.dispatchEvent(new chat.window.Event('visibilitychange'));
    await chat.flush();
    assert.equal(desc.textContent, 'на зміні');
    assert.equal(mark.textContent, 'на зміні');
    assert.equal(mark.hidden, false);

    chat.route('GET', /\/api\/chat\/on-shift$/, { onShift: { 9: false } });
    chat.window.Date.now = () => Date.now() + 20 * 60 * 1000;
    chat.doc.dispatchEvent(new chat.window.Event('visibilitychange'));
    await chat.flush();
    assert.equal(desc.textContent, 'не на зміні');
    assert.equal(mark.classList.contains('on-shift'), false);
});

test('the shift stands before the last visit, so a narrow phone does not cut it off', async () => {
    const chat = await openDm();
    const desc = chat.doc.getElementById('chatHeaderDesc');
    desc.dataset.text = 'був 2 години тому';
    chat.route('GET', /\/api\/chat\/on-shift$/, { onShift: { 9: false } });
    chat.window.Date.now = () => Date.now() + 10 * 60 * 1000;
    chat.doc.dispatchEvent(new chat.window.Event('visibilitychange'));
    await chat.flush();
    assert.equal(desc.textContent, 'не на зміні · був 2 години тому');
});

test('the chat app leads to CRM pages only in CRM mode and never through a new window', async () => {
    const app = { active: true, crmMode: false };
    const opened = [];
    const chat = await openDm((window) => {
        window.CrmChatApp = app;
        window.open = (url) => { opened.push(url); return null; };
    });
    await openCard(chat);
    const buttons = [...chat.doc.querySelectorAll('#chatInfoPanelBody [data-crm-page]')];
    assert.equal(buttons.length, 2);
    assert.ok(buttons.every((button) => button.hidden), 'simplified app');
    buttons.forEach((button) => button.click());
    assert.deepEqual(opened, []);
    assert.equal(chat.notices.length, 2);

    app.crmMode = true;
    chat.window.dispatchEvent(new chat.window.Event('crm:chat-app-mode'));
    assert.ok(buttons.every((button) => !button.hidden), 'CRM mode');
    app.crmMode = false;
    chat.window.dispatchEvent(new chat.window.Event('crm:chat-app-mode'));
    assert.ok(buttons.every((button) => button.hidden), 'CRM mode was switched off');

    app.active = false;
    buttons.forEach((button) => button.click());
    assert.deepEqual(opened, ['/tasks?assignee=olena', '/profile?id=9'], 'the full CRM keeps its new tab');
});
