'use strict';

// Pure parts of «З чату». The running app: tests/integration/booking-chat-notes.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const BookingChatNotes = require('../js/booking-chat-notes');
const ChatToBooking = require('../js/chat-to-booking');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const note = (values = {}) => ({ id: 1, text: 'Торт', addedBy: 'Орися', addedAt: '2026-12-31T12:05:00Z', photos: [], canRemove: false, ...values });

test('the block is empty without notes and never trusts a text', () => {
    assert.equal(BookingChatNotes.contentHtml({ notes: [] }), '');
    assert.equal(BookingChatNotes.contentHtml({ events: [] }), '');
    const html = BookingChatNotes.contentHtml({ notes: [note({ text: '<img src=x onerror=1>', addedBy: '<b>', photos: ['7"'], canRemove: true })] });
    assert.doesNotMatch(html, /<img src=x|<b>|7"/);
    assert.match(html, /&lt;img src=x/);
});

test('the time is the time of the Park, and only who may remove gets the button', () => {
    assert.match(BookingChatNotes.contentHtml({ notes: [note()] }), /Орися · 31 грудня о 14:05|Орися · 31 грудня, 14:05/);
    assert.doesNotMatch(BookingChatNotes.contentHtml({ notes: [note()] }), /Прибрати/);
    assert.match(BookingChatNotes.contentHtml({ notes: [note({ canRemove: true })] }), /data-note-remove="1">Прибрати/);
});

test('another business gets no block and asks for nothing', () => {
    assert.equal(BookingChatNotes.blockHtml({ id: 'X', businessContext: 'dar' }), '');
    assert.equal(BookingChatNotes.blockHtml(null), '');
});

test('the window: the event of the chat first, then others, everything escaped', () => {
    const event = { id: 'BK-1', date: '2031-05-10', time: '14:00', title: 'Піратська', room: 'Зал 1' };
    const other = { id: 'BK-2', date: '2031-05-11', time: '12:00', title: '<script>', room: '', customer: 'Вигадана' };
    const html = ChatToBooking.listHtml({ event, bookings: [other] }, '');
    assert.ok(html.indexOf('Свято цього чату') < html.indexOf('BK-1') && html.indexOf('BK-1') < html.indexOf('Інші свята') && html.indexOf('Інші свята') < html.indexOf('BK-2'));
    assert.match(html, /10\.05\.2031 · 14:00/);
    assert.doesNotMatch(html, /<script>/);
    assert.equal(ChatToBooking.listHtml({ event: null, bookings: [] }, ''), '');
    assert.doesNotMatch(ChatToBooking.listHtml({ event: null, bookings: [other] }, ''), /<h3>/, 'results of a search have no headings');
});

test('notes never reach paper, and the menu item is in the chat', () => {
    assert.match(read('css/booking-chat-notes.css'), /@media print \{\s*\.booking-chat-notes \{\s*display: none;/);
    assert.match(read('chat.html'), /data-action="to-booking"/);
});
