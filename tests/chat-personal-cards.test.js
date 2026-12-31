'use strict';

// Pure rules and windows of the personal «CRM» conversation.
// The running app: tests/integration/chat-personal-cards.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const personal = require('../services/chatCards/personal');
const { audienceOf } = require('../services/chatCards/personalAnnouncement');
const { isStarting, shiftSpan } = require('../services/chatCards/personalShift');
const { pickClientMetadata } = require('../services/chatMessageMetadata');
const ChatPersonalCards = require('../js/chat-personal-cards');
const TeamAnnouncements = require('../js/team-announcements');

const DATE = '2027-01-15';
// Kyiv is two hours ahead of UTC in January.
const kyiv = (time, date = DATE) => new Date(`${date}T${time}:00+02:00`);
const shift = (start, end, extra = {}) => ({ staff_id: 1, shift_date: DATE, shift_start: start, shift_end: end, segments: [], clock_in: null, clock_out: null, ...extra });
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

test('the automatic kinds have a switch, an announcement needs none', () => {
    assert.deepEqual([...personal.PERSONAL_RULE_CODES].sort(), ['chat_personal_deposit', 'chat_personal_schedule_wishes', 'chat_personal_shift_start']);
    assert.equal(personal.KINDS.announcement.rule, undefined);
    for (const kind of Object.values(personal.KINDS)) assert.doesNotMatch(kind.text, /[\d₴]/, 'the stored text is neutral');
});

test('a person cannot put a personal card into their own message', () => {
    assert.equal(pickClientMetadata({ personalCard: { id: 1, kind: 'announcement' } })?.personalCard, undefined);
});

test('a shift card is sent within an hour from the planned start, or from an earlier arrival', () => {
    const row = shift('10:00', '18:00');
    assert.equal(isStarting(row, kyiv('09:59')), false);
    assert.equal(isStarting(row, kyiv('10:00')), true);
    assert.equal(isStarting(row, kyiv('10:59')), true);
    assert.equal(isStarting(row, kyiv('11:00')), false, 'a late «твоя зміна почалась» helps nobody');
    const early = { ...row, clock_in: kyiv('09:40') };
    assert.equal(isStarting(early, kyiv('09:41')), true);
    assert.equal(isStarting({ ...row, clock_in: kyiv('10:30') }, kyiv('10:31')), true);
    assert.equal(isStarting({ ...early, clock_out: kyiv('09:50') }, kyiv('10:05')), false, 'the shift is already over');
    assert.equal(isStarting(shift(null, null), kyiv('10:00')), false, 'no hours, nothing to say');
});

test('a night shift goes on after midnight and stays one shift', () => {
    const row = shift('23:30', '07:00');
    assert.deepEqual([shiftSpan(row).startText, shiftSpan(row).endText], ['23:30', '07:00']);
    assert.equal(isStarting(row, kyiv('23:30')), true);
    assert.equal(isStarting(row, kyiv('00:10', '2027-01-16')), true);
    assert.equal(isStarting(row, kyiv('00:31', '2027-01-16')), false);
    assert.equal(isStarting(row, kyiv('00:10')), false, 'the night before is another shift');
});

test('an announcement goes to the chosen roles, extra roles count, its author is left out', () => {
    const people = new Map([[1, { role: 'creator' }], [2, { role: 'animator' }], [3, { role: 'cook', extra_roles: ['animator'] }], [4, { role: 'cook' }]]);
    assert.deepEqual(audienceOf({ audience_roles: [], created_by: 1 }, people), [2, 3, 4]);
    assert.deepEqual(audienceOf({ audience_roles: ['animator'], created_by: 1 }, people), [2, 3]);
    assert.deepEqual(audienceOf({ audience_roles: ['animator'], created_by: 2 }, people), [3]);
});

const NOW = kyiv('12:00');
const announcement = { id: 5, kind: 'announcement', state: 'open', title: '<b>Збори</b>', body: '<img src=x onerror=1>', author: 'Олена', publishedAt: kyiv('11:30'), canAcknowledge: true, acknowledgedAt: null };

test('announcement card: text is escaped, the button leaves after «Ознайомився»', () => {
    const html = ChatPersonalCards.cardHtml(announcement, {}, NOW);
    assert.match(html, /&lt;b&gt;Збори&lt;\/b&gt;/);
    assert.doesNotMatch(html, /<img|<b>/);
    assert.match(html, /data-personal-action="acknowledge">Ознайомився</);
    assert.match(html, /Олена · о 11:30/);
    const done = ChatPersonalCards.cardHtml({ ...announcement, canAcknowledge: false, acknowledgedAt: kyiv('11:45') }, {}, NOW);
    assert.match(done, /Ознайомлено о 11:45/);
    assert.doesNotMatch(done, /<button/);
    assert.match(ChatPersonalCards.cardHtml(announcement, { busy: true }, NOW), /disabled>Зберігаю…/);
    assert.match(ChatPersonalCards.cardHtml({ id: 5, kind: 'announcement', state: 'withdrawn' }, {}, NOW), /прибрали/);
    assert.match(ChatPersonalCards.cardHtml({ ...announcement, body: 'а'.repeat(900) }, {}, NOW), /Читати далі/);
    assert.doesNotMatch(ChatPersonalCards.cardHtml({ ...announcement, body: 'а'.repeat(900) }, { full: true }, NOW), /Читати далі/);
});

test('shift card: every line opens its section, empty lists say so', () => {
    const card = { id: 6, kind: 'shift_start', state: 'open', from: '10:00', until: '18:00', scheduleUrl: '/staff?x=1', events: [{ time: '12:00', room: 'Зал 1', program: 'Піратська', url: '/?bookingId=1' }],
        eventsTotal: 1, tasks: { total: 6, items: [{ title: 'Зустріти гостей', overdue: true, url: '/tasks?task=1' }] }, tasksUrl: '/tasks' };
    const html = ChatPersonalCards.cardHtml(card, {}, NOW);
    assert.match(html, /Сьогодні працюєш до 18:00/);
    assert.equal(html.match(/<a class="chat-personal-row"/g).length, 4);
    assert.match(html, /12:00 · Зал 1 · Піратська/);
    assert.match(html, /is-alert">Прострочена/);
    assert.match(html, /Усі задачі: 6/);
    const empty = ChatPersonalCards.cardHtml({ ...card, events: [], eventsTotal: 0, tasks: { total: 0, items: [] } }, {}, NOW);
    assert.match(empty, /Сьогодні немає/);
    assert.match(empty, /На сьогодні немає/);
});

test('deposit card: a button to the booking and no sum', () => {
    const html = ChatPersonalCards.cardHtml({ id: 7, kind: 'deposit', state: 'open', url: '/?bookingId=1', event: { date: '15 січня', time: '12:00', room: 'Зал 1' } }, {}, NOW);
    assert.match(html, /Клієнт заплатив завдаток/);
    assert.match(html, /href="\/\?bookingId=1">Відкрити бронювання</);
    assert.doesNotMatch(html, /грн|₴/);
});

test('purchase cards: what is asked and what came dearer, only a link and no decision in the chat', () => {
    const draw = card => ChatPersonalCards.cardHtml({ id: 8, url: '/warehouse#procurement/7', ...card }, {}, NOW);
    const asked = { kind: 'purchase_approval', state: 'open', what: 'Капці', supplier: 'Лінія <b>', total: '1 260 ₴', until: kyiv('11:30', '2027-01-18'), askedBy: 'Олена', askedAt: kyiv('11:30'),
        lines: [{ name: 'Капці <i>', count: '40 × 28,13 ₴' }], linesTotal: 1 };
    const open = draw(asked);
    assert.match(open, /Закупівля чекає вашого погодження[\s\S]*Лінія &lt;b&gt; · 1 260 ₴[\s\S]*Капці &lt;i&gt;[\s\S]*40 × 28,13 ₴/);
    assert.match(open, /Просить Олена, о 11:30\. Чекає до 18 січня о 11:30\./);
    assert.match(open, /is-primary" href="\/warehouse#procurement\/7">Переглянути й вирішити</);
    assert.doesNotMatch(open, /<button|<b>|<i>|Усього позицій/);
    assert.match(draw({ ...asked, linesTotal: 9 }), /Усього позицій: 9/);
    const over = { kind: 'purchase_approval', what: 'Капці', by: 'Марко', at: kyiv('11:45') };
    assert.match(draw({ ...over, state: 'approved' }), /Капці[\s\S]*Погоджено: Марко, о 11:45\.[\s\S]*>Відкрити закупівлю</);
    assert.match(draw({ ...over, state: 'rejected' }), /Відхилено: Марко, о 11:45\./);
    assert.match(draw({ kind: 'purchase_approval', what: 'Капці', state: 'withdrawn' }), /Запит відкликано/);
    assert.match(draw({ kind: 'purchase_approval', what: 'Капці', state: 'expired' }), /Строк запиту минув/);
    const dearer = draw({ kind: 'purchase_dearer', state: 'open', title: 'Капці на січень', supplier: 'Лінія', more: '37,50 ₴', receivedBy: 'Олена', lines: [{ name: 'Капці', count: '25 × 31,50 ₴', agreed: '30 ₴' }], linesTotal: 1 });
    assert.match(dearer, /ніж погодили: на 37,50 ₴[\s\S]*Капці на січень · Лінія[\s\S]*25 × 31,50 ₴, погодили по 30 ₴[\s\S]*Товар прийнято: Олена\./);
    for (const kind of ['purchase_approval', 'purchase_dearer']) assert.doesNotMatch(draw({ kind, state: 'closed' }), /<a |undefined|₴/, 'who lost the right sees no link and no sum');
});

test('a card of an unknown kind or without access shows one neutral line', () => {
    for (const card of [{ id: 1, kind: 'wish', state: 'open' }, { id: 1, kind: 'deposit', state: 'gone' }]) {
        assert.match(ChatPersonalCards.cardHtml(card, {}, NOW), /вже недоступне/);
    }
});

const item = (personalPart, extra = {}) => ({ id: 9, title: 'Збори', body: '', state: 'live', startsAt: NOW, audienceAll: true, personal: { requested: true, delivered: true, total: 3, acknowledged: 1, waiting: ['Ірина <i>', 'Петро'], remindAt: kyiv('11:50'), ...personalPart }, ...extra });

test('the author sees who has not pressed; a reader sees nothing of it', () => {
    const html = TeamAnnouncements.progressHtml(item(), NOW.getTime());
    assert.match(html, /Ознайомились 1 з 3/);
    assert.match(html, /Ірина &lt;i&gt;/);
    assert.match(html, /data-ta-action="remind" data-ta-id="9">/);
    assert.match(TeamAnnouncements.progressHtml(item({ remindAt: kyiv('12:05') }), NOW.getTime()), /data-ta-id="9" disabled/);
    assert.doesNotMatch(TeamAnnouncements.progressHtml(item({ waiting: [], acknowledged: 3 }), NOW.getTime()), /<button/);
    assert.match(TeamAnnouncements.progressHtml(item({ requested: false, delivered: false }), NOW.getTime()), /Надіслати кожному/);
    const reader = TeamAnnouncements.itemHtml({ ...item(), personal: undefined }, false, NOW.getTime());
    assert.doesNotMatch(reader, /Ознайомились|<button|Для кого/);
});

function page(api, canPublish = true) {
    const dom = new JSDOM('<body><button id="open"></button><div id="bar" hidden></div><div id="messages"></div></body>', { url: 'https://example.test/chat' });
    const { window } = dom;
    window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    window.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new window.Event('close')); };
    const notes = [];
    const windows = TeamAnnouncements.create({ api, notify: text => notes.push(text), canPublish: () => canPublish, window });
    const cards = ChatPersonalCards.create({
        api, window, announcements: windows, canPublish: () => canPublish, grow: (_box, change) => change(),
        bar: window.document.getElementById('bar'), messages: window.document.getElementById('messages')
    });
    return { window, doc: window.document, windows, cards, notes };
}

test('the form keeps the words after a refusal and sends once', async () => {
    const calls = [];
    let refuse = true;
    const { doc, windows, notes, window } = page(async (method, path, body) => {
        calls.push([method, path, body]);
        if (method === 'POST' && refuse) throw Object.assign(new Error('Збій'), { status: 500 });
        return method === 'POST' ? { announcement: {} } : { items: [], manage: true, audienceOptions: [{ role: 'animator', label: 'Аніматор' }] };
    });
    await windows.openForm(doc.getElementById('open'));
    const form = doc.querySelector('.ta-form');
    const send = async () => { form.dispatchEvent(new window.Event('submit', { cancelable: true })); await settle(); };
    await send();
    assert.equal(doc.getElementById('taTitleError').textContent, 'Напиши заголовок');
    assert.equal(calls.filter(call => call[0] === 'POST').length, 0);
    form.elements.title.value = 'Збори';
    await send();
    assert.equal(doc.getElementById('taFormError').textContent, 'Збій');
    assert.equal(form.elements.title.value, 'Збори');
    refuse = false;
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
    form.dispatchEvent(new window.Event('submit', { cancelable: true }));
    await settle();
    const posts = calls.filter(call => call[0] === 'POST');
    assert.equal(posts.length, 2, 'a double press sends one announcement');
    const [firstKey, secondKey] = posts.map(call => call[2].requestKey);
    assert.match(firstKey, /^[A-Za-z0-9-]{8,64}$/);
    assert.equal(secondKey, firstKey, 'the same words sent again are the same attempt');
    delete posts[1][2].requestKey;
    assert.deepEqual(posts[1][2], { title: 'Збори', body: '', audienceRoles: 'all', startsAt: null, endsAt: null });
    assert.deepEqual(notes, ['Оголошення надіслано']);
    assert.equal(windows.isOpen(), true, 'the list follows, with the new announcement in it');
    windows.close();
    assert.equal(windows.isOpen(), false);
});

test('changed words and the next announcement are new attempts', async () => {
    const keys = [];
    let refuse = true;
    const { doc, windows, window } = page(async (method, path, body) => {
        if (method !== 'POST') return { items: [], manage: true, audienceOptions: [] };
        keys.push(body.requestKey);
        if (refuse) throw new Error('offline');
        return { announcement: {} };
    });
    await windows.openForm(doc.getElementById('open'));
    const form = doc.querySelector('.ta-form');
    const send = async title => { form.elements.title.value = title; form.dispatchEvent(new window.Event('submit', { cancelable: true })); await settle(); };
    await send('Збори');
    await send('Збори о 10');
    refuse = false;
    await send('Збори');
    await send('Збори');
    assert.equal(keys[2], keys[0], 'back to the first words: still that attempt');
    assert.equal(new Set(keys).size, 3, 'after a success the same words are a new announcement');
});

test('«Прибрати» needs a second press; «Нагадати» asks the server once', async () => {
    const posts = [];
    const { doc, windows } = page(async (method, path) => {
        if (method === 'POST') { posts.push(path); return { reminded: 2 }; }
        return { items: [item({ remindAt: '2020-01-01T00:00:00Z' })], manage: true };
    });
    await windows.openList(doc.getElementById('open'));
    doc.querySelector('[data-ta-action="archive"]').click();
    assert.deepEqual(posts, []);
    assert.equal(doc.querySelector('[data-ta-action="archive"]').textContent, 'Точно прибрати?');
    doc.querySelector('[data-ta-action="remind"]').click();
    await settle();
    assert.deepEqual(posts, ['/api/team-announcements/9/remind']);
});

test('the bar is there only in «CRM», «Нове оголошення» only for a publisher', () => {
    for (const canPublish of [true, false]) {
        const { window, doc } = page(async () => ({}), canPublish);
        const select = type => window.dispatchEvent(new window.CustomEvent('chat:channel-selected', { detail: { type } }));
        select('crm');
        assert.equal(doc.getElementById('bar').hidden, false);
        assert.equal(Boolean(doc.querySelector('[data-personal-bar="new"]')), canPublish);
        assert.equal(doc.body.classList.contains('is-crm-chat'), true);
        select('channel');
        assert.equal(doc.getElementById('bar').hidden, true);
        assert.equal(doc.body.classList.contains('is-crm-chat'), false);
    }
});

test('a message shows its card after the answer and one press of «Ознайомився» is one request', async () => {
    const calls = [];
    const { doc, cards } = page(async (method, path) => {
        calls.push(`${method} ${path}`);
        return method === 'GET' ? { cards: [announcement] } : { card: { ...announcement, canAcknowledge: false, acknowledgedAt: NOW } };
    });
    const message = id => ({ id: 1, metadata: { personalCard: { id, kind: 'announcement' } } });
    assert.equal(cards.messageHtml({ id: 1, metadata: {} }), '');
    doc.getElementById('messages').innerHTML = `<div class="chat-message">${cards.messageHtml(message(5))}</div>`;
    await settle();
    const button = doc.querySelector('[data-personal-action="acknowledge"]');
    button.click();
    button.click();
    await settle();
    assert.deepEqual(calls, ['GET /api/chat-personal/cards?ids=5', 'POST /api/chat-personal/cards/5/acknowledge']);
    assert.match(doc.getElementById('messages').textContent, /Ознайомлено/);
});
