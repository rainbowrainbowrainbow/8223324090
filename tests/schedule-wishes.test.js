'use strict';

// Pure rules and windows of the wishes for the schedule.
// The running app: tests/integration/schedule-wishes.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { DEFAULT_PARK_SCHEDULE_RULE } = require('../services/parkScheduleRule');
const { normalizeDays, periodLabel, periodsToAsk } = require('../services/scheduleWishes');
const { classifyMigration } = require('../scripts/production-block-policy');
const ChatPersonalCards = require('../js/chat-personal-cards');
const ScheduleWishes = require('../js/schedule-wishes');

// Kyiv is two hours ahead of UTC in winter.
const kyiv = (date, time = '12:00') => new Date(`${date}T${time}:00+02:00`);
const asked = (date, time, rule = DEFAULT_PARK_SCHEDULE_RULE) => periodsToAsk(rule, kyiv(date, time)).map(period => period.from + '…' + period.through);
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

test('the question comes one day before the task is created, in the daytime', () => {
    assert.deepEqual(asked('2027-01-20'), ['2027-02-01…2027-02-15']);
    assert.deepEqual(asked('2027-01-03'), ['2027-01-16…2027-01-31']);
    assert.deepEqual(asked('2027-02-03'), ['2027-02-16…2027-02-28']);
    assert.deepEqual(asked('2026-12-20'), ['2027-01-01…2027-01-15'], 'over the new year');
    for (const [date, time] of [['2027-01-19'], ['2027-01-20', '09:59'], ['2027-01-20', '21:00'], ['2027-01-22'], ['2027-01-05']]) assert.deepEqual(asked(date, time), [], date + ' ' + time);
    assert.deepEqual(asked('2027-01-21'), ['2027-02-01…2027-02-15'], 'a day without the server is made up for');
});

test('the day follows the rule of the task, not a text', () => {
    const rule = { ...DEFAULT_PARK_SCHEDULE_RULE, firstHalf: { createDay: 1, dueDay: null }, secondHalf: { createDay: 10, dueDay: 12 } };
    assert.deepEqual(asked('2027-01-31', '12:00', rule), ['2027-03-01…2027-03-15'], 'the last day of the month before');
    assert.deepEqual(asked('2027-01-09', '12:00', rule), ['2027-01-16…2027-01-31']);
    assert.deepEqual(asked('2027-01-20', '12:00', rule), []);
    assert.deepEqual(asked('2027-01-20', '12:00', { ...DEFAULT_PARK_SCHEDULE_RULE, enabled: false }), [], 'no task, no question');
});

test('an answer holds only days of its period', () => {
    const period = { from: '2027-02-16', through: '2027-02-28' };
    assert.equal(periodLabel(period), '16–28 лютого');
    assert.deepEqual(normalizeDays(period, ['2027-02-20', '2027-02-16', '2027-02-20']), ['2027-02-16', '2027-02-20']);
    assert.deepEqual(normalizeDays(period, []), []);
    for (const wrong of [undefined, null, '2027-02-16', ['2027-02-15'], ['2027-03-01'], [16], [null], ['2027-02-29'], Array(14).fill('2027-02-16')]) assert.equal(normalizeDays(period, wrong), null);
});

test('the tables and the switch are separate migrations, the switch is off', () => {
    const read = name => fs.readFileSync(path.join(__dirname, '../db/migrations', name), 'utf8');
    for (const [name, kind] of [['539_schedule_day_wishes.sql', 'schema'], ['540_schedule_wishes_rule.sql', 'seed']]) {
        const migration = classifyMigration('db/migrations/' + name, read(name));
        assert.equal(migration.kind, kind);
        assert.equal(migration.red, false, migration.redReason);
    }
    assert.match(read('540_schedule_wishes_rule.sql'), /'\[\]'::jsonb, false,/);
    assert.doesNotMatch(read('539_schedule_day_wishes.sql'), /INSERT INTO|UPDATE /);
});

const CARD = { id: 4, kind: 'schedule_wishes', state: 'open', from: '2027-02-01', through: '2027-02-15', label: '1–15 лютого', days: null };
const html = (card, ui = {}) => ChatPersonalCards.cardHtml({ ...CARD, ...card }, ui);

test('the card shows only the asked days, under their weekdays', () => {
    const calendar = html();
    assert.equal(calendar.match(/data-personal-action="pick"/g).length, 15);
    assert.match(calendar, /data-value="2027-02-01"[^>]*grid-column-start:1/, 'the first of February 2027 is a Monday');
    assert.match(html({ from: '2027-01-16', through: '2027-01-31' }), /data-value="2027-01-16"[^>]*grid-column-start:6/);
    assert.match(calendar, /data-personal-action="wish" disabled>Готово/, 'nothing is chosen yet');
    assert.match(html({}, { picked: ['2027-02-03'] }), /data-value="2027-02-03" aria-pressed="true"/);
    assert.doesNotMatch(html({}, { picked: ['2027-02-03'] }), /data-personal-action="wish" disabled/);
});

test('the card after an answer, and when it is too late', () => {
    assert.match(html({ days: ['2027-02-03', '2027-02-10'] }), /Просиш вільні: 3, 10[\s\S]*data-personal-action="edit">Змінити/);
    assert.match(html({ days: [] }), /Тобі все підходить/);
    const set = html({ state: 'set', closedText: 'Графік уже виставлено.', days: ['2027-02-03'] }, { picked: ['2027-02-04'] });
    assert.match(set, /Графік уже виставлено\.[\s\S]*Просиш вільні: 3/);
    assert.doesNotMatch(set, /<button/);
});

test('days are chosen without the server, the answer is one request, a refusal keeps the choice', async () => {
    const dom = new JSDOM('<body><div id="messages"></div></body>', { url: 'https://example.test/chat' });
    const calls = [];
    let view = { ...CARD };
    let refuse = false;
    const messages = dom.window.document.getElementById('messages');
    const cards = ChatPersonalCards.create({
        window: dom.window, messages, grow: (_el, change) => change(), notify() {}, canPublish: () => false,
        api: async (method, url, body) => {
            calls.push([method, url, body]);
            if (method === 'GET') return { cards: [view] };
            if (refuse) throw new Error('offline');
            view = { ...view, days: body.days };
            return { card: view };
        }
    });
    const message = { metadata: { personalCard: { id: 4, kind: 'schedule_wishes' } } };
    messages.innerHTML = `<div class="chat-message">${cards.messageHtml(message)}</div>`;
    await settle();
    const button = (action, value) => messages.querySelector(`[data-personal-action="${action}"]${value ? `[data-value="${value}"]` : ''}`);
    button('pick', '2027-02-10').focus();
    button('pick', '2027-02-10').click();
    assert.equal(dom.window.document.activeElement, button('pick', '2027-02-10'), 'the keyboard stays on the pressed day');
    button('pick', '2027-02-03').click();
    button('pick', '2027-02-05').click();
    button('pick', '2027-02-05').click();
    assert.equal(calls.filter(call => call[0] === 'POST').length, 0);
    refuse = true;
    button('wish').click();
    await settle();
    assert.match(messages.textContent, /Не збереглось/);
    assert.equal(button('pick', '2027-02-03').getAttribute('aria-pressed'), 'true');
    refuse = false;
    button('wish').click();
    await settle();
    assert.deepEqual(calls.at(-1), ['POST', '/api/chat-personal/cards/4/answer', { days: ['2027-02-03', '2027-02-10'] }]);
    assert.match(messages.textContent, /Просиш вільні: 3, 10/);
    button('edit').click();
    assert.equal(button('pick', '2027-02-10').getAttribute('aria-pressed'), 'true', 'the change starts from the answer');
    button('all-fine').click();
    await settle();
    assert.deepEqual(calls.at(-1)[2], { days: [] });
    assert.match(messages.textContent, /Тобі все підходить/);
    dom.window.close();
});

const PERIOD = { from: '2027-02-01', through: '2027-02-15', label: '1–15 лютого', people: [
    { staffId: 1, name: '<b>Ірина</b>', asked: true, days: ['2027-02-03', '2027-02-04'], late: true },
    { staffId: 2, name: 'Петро', asked: true, days: [], late: false },
    { staffId: 3, name: 'Оля', asked: true, days: null, late: false },
    { staffId: 4, name: 'Ніна', asked: false, days: null, late: false }
] };

test('the manager sees who asked for what, who is late and who is silent', () => {
    const list = ScheduleWishes.listHtml({ periods: [PERIOD] });
    assert.match(list, /просять вільні дні: 1 · усе підходить: 1 · не відповіли: 1/);
    assert.match(list, /&lt;b&gt;Ірина&lt;\/b&gt; · <b>3, 4<\/b> <span class="schedule-wish-late">/);
    assert.match(list, /Не відповіли: 1<\/h4><ul><li>Оля</);
    assert.match(list, /не мають чату в CRM: 1<\/h4><ul><li>Ніна</);
    assert.doesNotMatch(list, /<b>Ірина/);
    const wishes = { periods: [PERIOD] };
    assert.equal(ScheduleWishes.asks(wishes, 1, '2027-02-03'), true);
    assert.equal(ScheduleWishes.asks(wishes, 1, '2027-02-05'), false);
    assert.equal(ScheduleWishes.asks(wishes, 3, '2027-02-03'), false);
    assert.equal(ScheduleWishes.markHtml(null, 1, '2027-02-03'), '');
});

test('without the wishes the schedule opens and says so; no right is silence', async () => {
    const load = answer => ScheduleWishes.load('2027-02-01', '2027-02-15', async () => { if (answer instanceof Error) throw answer; return answer; });
    assert.match(ScheduleWishes.listHtml(await load(new Error('offline'))), /не завантажились/);
    assert.match(ScheduleWishes.listHtml(await load({ ok: false, status: 503 })), /не завантажились/);
    assert.equal(ScheduleWishes.listHtml(await load({ ok: false, status: 403 })), '');
    assert.equal(ScheduleWishes.listHtml(await load({ ok: true, status: 200, json: async () => ({ periods: [] }) })), '');
});
