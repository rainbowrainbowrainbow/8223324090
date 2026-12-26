'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deadlineFromMessage, titleFromMessage } = require('../services/chatRepairs');
const { taskSourceSummary } = require('../services/taskDetailContract');
const { ownersFor, slotHtml } = require('../js/chat-repairs');

const now = new Date('2026-12-26T10:00:00Z'); // 12:00 in Kyiv

test('the term is read from the words of the message', () => {
    const read = text => deadlineFromMessage(text, now);
    assert.equal(read('полагодь до 15:00'), '2026-12-26T15:00');
    assert.equal(read('Завтра о 9.30 прийде майстер'), '2026-12-27T09:30');
    assert.equal(read('треба завтра'), '2026-12-27T18:00');
    assert.equal(read('зробити сьогодні'), '2026-12-26T18:00');
    assert.equal(read('до 11:00'), null, 'a past time is not a term');
    assert.equal(read('рахунок на 12.50 грн, позавтрашній'), '2026-12-26T12:50');
    assert.equal(read('кабель 220 не працює, акт від 24.12.2026'), null);
    assert.equal(read(''), null);
});

test('the title is the message without mentions', () => {
    assert.equal(titleFromMessage('@valera, не  працює\nкавомашина'), 'не працює кавомашина');
    assert.equal(titleFromMessage('я'.repeat(300)).length, 200);
});

test('the card is safe and a message without a task is visible only in the breakdown channel', () => {
    const repair = { taskId: 7, title: '<img src=x>', state: 'done', owner: null, canOpen: true };
    const card = slotHtml(repair, { isRepairChannel: true, canCreate: true });
    assert.match(card, /Полагоджено/);
    assert.match(card, /Без відповідального/);
    assert.match(card, /open=7&/);
    assert.doesNotMatch(card, /<img|Створити ремонт/);
    assert.doesNotMatch(slotHtml({ ...repair, canOpen: false }, {}), /href/);
    assert.equal(slotHtml(null, { isRepairChannel: false, canCreate: true }), '');
    assert.match(slotHtml(null, { isRepairChannel: true, canCreate: true }), /Задачі ще немає.*Створити ремонт/);
    assert.match(slotHtml({ ...repair, state: 'cancelled' }, { isRepairChannel: true, canCreate: true }), /Скасовано.*Створити ремонт/);
});

test('a zone adds only its own people', () => {
    const form = { people: [{ id: 1, always: true }, { id: 2, always: false }], zones: [{ id: 5, people: [2] }] };
    assert.deepEqual(ownersFor(form, null).map(person => person.id), [1]);
    assert.deepEqual(ownersFor(form, 5).map(person => person.id), [1, 2]);
});

test('the task links back to the chat', () => {
    assert.equal(taskSourceSummary({ source_type: 'chat_message', source_id: '9', chatChannelId: 4 }).href, '/chat?channelId=4');
});

test('an empty zone means no zone, not a wrong one', async () => {
    const { parseRepairZone } = require('../services/repairs');
    const db = { query: async () => { throw new Error('zones are not read'); } };
    const parse = body => parseRepairZone(db, body, { category: 'repair', businessContext: 'event_genix' });
    assert.equal(await parse({}), undefined);
    for (const repairZoneId of [null, '']) assert.equal(await parse({ repairZoneId }), null);
});
