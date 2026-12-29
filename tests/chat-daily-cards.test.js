'use strict';

// Pure windows and views of the cards of the day. The running app: tests/integration/chat-daily-cards.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const daily = require('../services/chatCards/daily');
const { companyDay, normalizeCompanyWorkingHours } = require('../services/companyWorkingHours');
const { pickClientMetadata } = require('../services/chatMessageMetadata');
const ChatDailyCards = require('../js/chat-daily-cards');

const DAY = '2027-01-15';
const kyiv = (time, date = DAY) => new Date(`${date}T${time}:00+02:00`);
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

test('the summary may go from 9:00 until closing, the handover from half an hour before closing until midnight', () => {
    const { closesAt } = companyDay(normalizeCompanyWorkingHours({ weekday: { start: '12:00', end: '20:00' }, weekend: { start: '10:00', end: '20:00' } }), DAY);
    const summary = daily.KINDS.morning_summary.window(DAY, { closesAt });
    assert.deepEqual([summary.from, summary.until], [kyiv('09:00'), closesAt]);
    const handover = daily.KINDS.shift_handover.window(DAY, { closesAt });
    assert.equal(closesAt - handover.from, 30 * 60_000);
    assert.deepEqual(handover.until, kyiv('00:00', '2027-01-16'));
});

test('the stored text is neutral, both switches come off, and tables and data are in different migrations', () => {
    for (const kind of Object.values(daily.KINDS)) assert.doesNotMatch(kind.text, /[\d₴]/);
    const read = name => fs.readFileSync(path.join(__dirname, '../db/migrations', name), 'utf8');
    const seed = read('533_chat_daily_card_rules.sql');
    for (const code of daily.RULE_CODES) assert.match(seed, new RegExp(`'${code}'[^\\n]*, false, 0,`));
    assert.doesNotMatch(seed, /CREATE TABLE|ALTER TABLE/);
    assert.doesNotMatch(read('532_chat_daily_cards.sql'), /INSERT INTO|UPDATE /);
});

test('the release controller accepts both migrations', () => {
    const { classifyMigration } = require('../scripts/production-block-policy');
    for (const [name, kind] of [['532_chat_daily_cards.sql', 'schema'], ['533_chat_daily_card_rules.sql', 'seed']]) {
        const file = 'db/migrations/' + name;
        const result = classifyMigration(file, fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
        assert.deepEqual([result.kind, result.red, Boolean(result.safety && result.rollback)], [kind, false, true], name);
    }
});

test('a person cannot put a card of the day into their own message', () => {
    assert.equal(pickClientMetadata({ dailyCard: { id: 1, kind: 'shift_handover' } })?.dailyCard, undefined);
});

const NOW = kyiv('20:00');
const none = { total: 0, hidden: false, items: [] };
const text = (card, ui) => new JSDOM(ChatDailyCards.cardHtml(card, ui, NOW)).window.document.body.textContent;
const summary = extra => ({ id: 1, kind: 'morning_summary', state: 'open', about: '2027-01-14', events: 0, repairs: none, tasks: none, ...extra });
const handover = extra => ({ id: 2, kind: 'shift_handover', state: 'open', day: DAY, events: none, repairs: none, tasks: none, note: '', handedAt: null, acceptedAt: null, canHandOver: true, canAccept: false, ...extra });

test('a quiet day says so in words', () => {
    const said = text(summary());
    for (const part of ['Підсумок за 14 січня', 'Проблем не записано', 'Вчора свят не було', 'Нових поломок не записано']) assert.ok(said.includes(part), part);
    const evening = text(handover());
    for (const part of ['Усе полагоджено', 'Завислих задач немає', 'До кінця завтрашнього дня немає']) assert.ok(evening.includes(part), part);
});

test('what a person may not see is left out, not called empty', () => {
    const said = text(summary({ events: null, repairs: null, tasks: null }));
    assert.doesNotMatch(said, /не було|Немає|Проблем не записано/);
    assert.match(said, /Для ваших доступів тут нічого немає/);
    for (const tasks of [null, { total: 0, hidden: true, items: [] }]) assert.doesNotMatch(text(summary({ tasks })), /Проблем не записано/, 'a partial view does not promise a quiet day');
    assert.match(text(handover({ tasks: { total: 0, hidden: true, items: [] } })), /Задачі, що зависли\s*Є, але вам їх не видно/);
});

test('lists are short, tell how many are left and escape titles', () => {
    const items = [{ title: '<img src=x>', owner: 'Орися', state: 'open', url: '/tasks?id=1' }, { title: 'Друга', state: 'done', url: '/tasks?id=2' }];
    const html = ChatDailyCards.cardHtml(summary({ repairs: { total: 7, items } }), {}, NOW);
    assert.ok(!html.includes('<img'));
    assert.match(text(summary({ repairs: { total: 7, items } })), /Орися[\s\S]*Уже зроблено[\s\S]*І ще 5/);
});

test('the handover goes from «Передав» to «Прийняв» and ends', () => {
    assert.match(text(handover()), /Передав/);
    const mine = text(handover({ canHandOver: false, handedAt: NOW, handedBy: 'Орися', note: 'Ключ у касі' }));
    assert.match(mine, /Ключ у касі[\s\S]*Передано о 20:00 · Орися[\s\S]*Чекаємо/);
    assert.match(text(handover({ canHandOver: false, handedAt: NOW, handedBy: 'Орися', canAccept: true })), /Прийняв/);
    const done = text(handover({ canHandOver: false, handedAt: NOW, handedBy: 'Орися', acceptedAt: NOW, acceptedBy: 'Леся' }));
    assert.match(done, /Прийнято о 20:00 · Леся/);
    assert.doesNotMatch(done, /Чекаємо|Прийняв/);
    assert.match(text(handover({ state: 'past', canHandOver: false })), /Цю зміну не передали/);
});

test('the switches are offered only in ordinary chats of the team', () => {
    assert.equal(ChatDailyCards.mayHaveRules({ id: 1, type: 'general', isDefault: false }), true);
    for (const other of [null, { isDm: true }, { isDefault: true }, { linkedEntityType: 'business' }, { type: 'crm' }, { type: 'booking' }]) assert.equal(ChatDailyCards.mayHaveRules(other), false);
});

test('a note being written survives a repaint and a failed save', async t => {
    const dom = new JSDOM('<div id="feed"></div>', { url: 'https://crm.test/' });
    t.after(() => dom.window.close());
    const doc = dom.window.document;
    const feed = doc.getElementById('feed');
    let view = handover();
    let fail = true;
    const sent = [];
    const cards = ChatDailyCards.create({
        window: dom.window, messages: feed, grow: (_el, change) => change(), notify() {}, canSetRules: () => false,
        api: async (method, url, body) => {
            if (method === 'GET') return { cards: [view] };
            sent.push([url, body]);
            if (fail) throw new Error('offline');
            view = handover({ canHandOver: false, handedAt: NOW, note: body.note });
            return { card: view };
        }
    });
    feed.innerHTML = cards.messageHtml({ metadata: { dailyCard: { id: 2, kind: 'shift_handover' } } });
    await settle();
    const field = () => feed.querySelector('textarea');
    field().focus();
    field().value = 'Ключ у касі';
    field().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    view = handover({ repairs: { total: 1, items: [{ title: 'Кран', state: 'open', owner: '', url: '/tasks' }] } });
    dom.window.dispatchEvent(new dom.window.CustomEvent('ws:chat', { detail: { eventType: 'chat:card-changed', payload: { dailyCardId: 2 } } }));
    await settle();
    assert.match(feed.textContent, /Кран/);
    assert.equal(field().value, 'Ключ у касі');
    assert.equal(doc.activeElement, field(), 'the keyboard of the phone stays');
    feed.querySelector('[data-daily-action="hand-over"]').click();
    await settle();
    assert.match(feed.querySelector('[role="alert"]').textContent, /Не збереглось/);
    assert.equal(field().value, 'Ключ у касі');
    fail = false;
    feed.querySelector('[data-daily-action="hand-over"]').click();
    feed.querySelector('[data-daily-action="hand-over"]').click();
    await settle();
    assert.deepEqual(sent.at(-1), ['/api/chat-daily/cards/2/hand-over', { note: 'Ключ у касі' }]);
    assert.equal(sent.length, 2, 'a double press is one request');
    assert.equal(field(), null);
});
