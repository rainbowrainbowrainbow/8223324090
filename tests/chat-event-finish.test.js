'use strict';

// Pure parts of «after an event». The running app: tests/integration/chat-event-finish.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { classifyMigration } = require('../scripts/production-block-policy');
const { cardHtml } = require('../js/chat-record-cards');
const { chatsText } = require('../js/chat-event-cards');
const ChatArchive = require('../js/chat-archive');
const EventFeedback = require('../js/event-feedback');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('the migrations are one additive schema and one seed that is off', () => {
    for (const [file, kind] of [['536_chat_event_finish.sql', 'schema'], ['537_chat_event_finish_rules.sql', 'seed']]) {
        const sql = read('db/migrations/' + file);
        assert.match(sql, new RegExp('^-- MIGRATION_KIND: ' + kind));
        const verdict = classifyMigration('db/migrations/' + file, sql);
        assert.deepEqual([verdict.kind, verdict.red], [kind, false], file + ': the release controller lets it through');
        assert.doesNotMatch(sql, /is_active[^;]*VALUES[^;]*true/s);
    }
});

test('the question: two buttons, then a line of text, and words of a person are escaped', () => {
    const open = { kind: 'event_feedback', state: 'open', date: '10 травня', time: '14:00', room: 'Зал <1>', answer: null, canPress: true };
    const first = cardHtml(open, {});
    assert.match(first, /10 травня · 14:00 · Зал &lt;1&gt;/);
    assert.equal(first.match(/<button/g).length, 2);
    assert.doesNotMatch(first, /textarea|undefined/);
    assert.equal(cardHtml(open, { busy: true }).match(/ disabled/g).length, 2);
    const answered = cardHtml({ ...open, answer: { outcome: 'problem', comment: '<b>' } }, {});
    assert.match(answered, /data-record-action="problem" aria-pressed="true"/);
    assert.match(answered, /Що сталося\?[\s\S]*<textarea[^>]*maxlength="500"[^>]*><\/textarea>[\s\S]*Відповідь і текст збережено/);
    assert.match(cardHtml(open, { error: 'Не збереглось' }), /role="alert">Не збереглось/);
    const late = cardHtml({ ...open, canPress: false, answer: { outcome: 'good', comment: '<b>' } }, {});
    assert.match(late, /Ваша відповідь: Усе добре\. &lt;b&gt;/);
    assert.match(cardHtml({ ...open, canPress: false }, {}), /Час на відповідь минув/);
    for (const state of ['closed', 'gone', 'early']) assert.doesNotMatch(cardHtml({ kind: 'event_feedback', state }, {}), /undefined|<button|<a /, state);
    assert.doesNotMatch(late, /<button/);
});

test('the answers on a page are escaped and never printed', () => {
    const html = EventFeedback.listHtml([{ bookingId: 'B', date: '10 травня', time: '14:00', answers: [{ name: '<i>', outcome: 'problem', comment: '<script>' }, { name: '', outcome: 'good', comment: '' }] }]);
    assert.match(html, /Були проблеми[\s\S]*&lt;i&gt;[\s\S]*&lt;script&gt;[\s\S]*Усе добре/);
    assert.doesNotMatch(html, /<script>|<i>/);
    assert.match(read('css/event-feedback.css'), /@media print \{\s*\.event-feedback \{\s*display: none;/);
    assert.match(read('booking-summary.html'), /id="bookingSummaryFeedback"[\s\S]*id="bookingSummaryPrintRoot"/, 'outside the printed document');
});

test('numbers of chats are written in Ukrainian; the archive says which chats went there by themselves', () => {
    assert.deepEqual([1, 2, 5, 11, 12, 21, 24, 111, 112].map(chatsText),
        ['1 чат', '2 чати', '5 чатів', '11 чатів', '12 чатів', '21 чат', '24 чати', '111 чатів', '112 чатів']);
    const list = ChatArchive.listHtml([{ id: 1, name: 'A', archivedAt: '2031-05-10T10:00:00Z', afterEvent: true, canRestore: true }, { id: 2, name: 'B', archivedAt: '2031-05-10T10:00:00Z' }], '', null);
    assert.equal(list.match(/сам, через 7 днів після свята/g).length, 1);
});
