'use strict';

// Pure parts of the record cards. The running app: tests/integration/chat-record-cards.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { classifyMigration } = require('../scripts/production-block-policy');
const { mayBeLimited } = require('../services/chatCards/visibility');
const { pickClientMetadata } = require('../services/chatMessageMetadata');
const { cardHtml } = require('../js/chat-record-cards');

const moment = value => 'о ' + String(value).slice(11, 16);
const field = (key, value) => ({ key, label: key, value });

test('the migrations are one additive schema and one seed that is off', () => {
    for (const [file, kind] of [['527_chat_record_cards.sql', 'schema'], ['528_chat_cleaning_card_rule.sql', 'seed']]) {
        const sql = fs.readFileSync(path.join(__dirname, '../db/migrations', file), 'utf8');
        assert.match(sql, new RegExp('^-- MIGRATION_KIND: ' + kind));
        const verdict = classifyMigration('db/migrations/' + file, sql);
        assert.deepEqual([verdict.kind, verdict.red], [kind, false], file + ': the release controller lets it through');
        assert.doesNotMatch(sql, /is_active[^;]*VALUES[^;]*true/s);
    }
});

test('a client cannot write a card, and the push asks who may have one', () => {
    assert.equal(pickClientMetadata({ recordCard: { kind: 'booking', id: 'BK-1' } }), null);
    assert.equal(mayBeLimited({ metadata: { recordCard: { kind: 'cleaning' } } }), true);
    assert.equal(mayBeLimited({ metadata: {} }), false);
});

test('what became of a shortage: a line for each thing, the link only when the server gave it', () => {
    const card = cardHtml({ kind: 'purchase_need', state: 'active', needs: [
        { title: 'Капці <b>', state: 'open', text: 'Замовлено, чекаємо 14 травня', url: '/warehouse#needs/5' }, { title: 'Шампунь', state: 'done', text: 'Отримано' }, { title: 'Електрик', state: 'dropped', text: 'Вирішили не замовляти' }
    ] }, {}, moment);
    assert.match(card, /Капці &lt;b&gt;<\/strong><p>Замовлено, чекаємо 14 травня[\s\S]*href="\/warehouse#needs\/5">Відкрити потребу[\s\S]*Шампунь[\s\S]*Отримано[\s\S]*Електрик/);
    assert.equal(card.match(/<a /g).length, 1);
    assert.equal(card.match(/is-muted/g).length, 2, 'what is over is quieter');
    assert.match(cardHtml({ kind: 'purchase_need', state: 'closed' }, {}, moment), /недоступний/);
});

test('a card shows what the server sent and nothing it did not', () => {
    const booking = cardHtml({ kind: 'booking', state: 'active', fields: [field('date', '10 травня'), field('time', '14:00–16:00'), field('room', 'Зал <1>'), field('menu', 'Довге меню')] }, {}, moment);
    assert.match(booking, /10 травня · 14:00–16:00/);
    assert.match(booking, /Зал &lt;1&gt;/);
    assert.doesNotMatch(booking, /Довге меню|Відкрити бронювання|undefined/, 'no link without a right, the menu is in the sheet');
    const customer = cardHtml({ kind: 'customer', state: 'active', url: '/customers?open=5', fields: [field('name', 'Вигадана'), field('phone', '+38 (000) 000')] }, {}, moment);
    assert.match(customer, /href="tel:\+38000000"/);
    assert.match(customer, /href="\/customers\?open=5"/);
    for (const kind of ['booking', 'customer', 'product', 'cleaning']) {
        for (const state of ['closed', 'gone', 'cancelled']) assert.doesNotMatch(cardHtml({ kind, state }, {}, moment), /undefined|<button|<a /, kind + state);
    }
});

test('«Прибрано» is one button, busy while it saves, and gone when the room is clean', () => {
    const open = { kind: 'cleaning', state: 'open', room: 'Зал 1', until: '2031-05-10T14:15:00Z', canPress: true };
    assert.match(cardHtml(open, {}, moment), /Прибрати: Зал 1[\s\S]*До 17:15[\s\S]*data-record-action="cleaned">/);
    assert.match(cardHtml(open, { busy: true }, moment), /disabled[\s\S]*Зберігаю…/);
    assert.match(cardHtml(open, { error: 'Не збереглось' }, moment), /role="alert">Не збереглось/);
    const done = cardHtml({ kind: 'cleaning', state: 'done', room: 'Зал 1', doneAt: '2031-05-10T17:20:00Z', doneBy: 'Роман' }, {}, moment);
    assert.match(done, /Прибрано[\s\S]*Зал 1 · о 17:20 · Роман/);
    assert.doesNotMatch(done, /<button/);
});

test('a page that slept asks about its messages: a card may have come meanwhile', async t => {
    const { JSDOM } = require('jsdom');
    const said = { 11: '<div class="chat-bubble-content">Слова</div>', 12: '<div class="chat-own-line"><div class="chat-bubble-content">Капці</div><span>14:00</span></div>', 13: '<div class="chat-file-attachment"></div>' };
    const dom = new JSDOM(Object.keys(said).map(id => `<div class="chat-message" data-message-id="${id}"><div class="chat-bubble">${said[id]}<div class="chat-reactions"></div><div class="chat-msg-actions"></div></div></div>`).join('') + '<div class="chat-message" data-message-id="null"></div>');
    t.after(() => dom.window.close());
    const { document } = dom.window;
    const asked = [];
    let cards = [];
    const service = require('../js/chat-record-cards').create({
        window: dom.window, moment, grow: (_box, change) => change(), openSheet() {},
        api: async (_method, path) => { asked.push(path.split('messages=')[1]); return { cards }; }
    });
    const settle = () => new Promise(done => setTimeout(done, 15));
    const wake = async () => { dom.window.dispatchEvent(new dom.window.Event('ws:reconnected')); await settle(); };
    await wake();
    assert.deepEqual([asked, document.querySelectorAll('[data-record-card]').length], [['11,12,13'], 0], 'an ordinary message stays ordinary');
    assert.equal(service.messageHtml({ id: 11, metadata: {} }), '', 'and gets no empty place when it is drawn again');
    cards = [12, 13].map(messageId => ({ messageId, kind: 'purchase_need', state: 'active', needs: [{ title: 'Капці', state: 'open', text: 'Записано' }] }));
    await wake();
    for (const [id, above] of [[12, 'chat-own-line'], [13, 'chat-file-attachment']]) {
        const box = document.querySelector(`[data-message-id="${id}"] [data-record-card="${id}"]`);
        assert.match(box.textContent, /Капці\s*Записано/);
        assert.deepEqual([box.previousElementSibling.className, box.nextElementSibling.className], [above, 'chat-reactions'], 'under the words, or the photo that came without any');
    }
    await wake();
    assert.equal(document.querySelectorAll('[data-record-card]').length, 2, 'one card each, however often the page wakes');
});
