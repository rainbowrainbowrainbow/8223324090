'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

function page(html, script, globals) {
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://crm.test/customers?tab=calls' });
    Object.assign(dom.window, {
        escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`),
        getAuthHeaders: () => ({}), showNotification() {}, ...globals
    });
    dom.window.eval(read(script));
    return dom.window;
}

const entry = (key, name, extra = {}) => ({
    key, names: [name], children: [{ id: Number(key), name }], birthdayOn: '2027-01-20', daysLeft: 22, turns: 7,
    open: true, attempts: 0, status: 'new', ...extra
});
const queue = (extra = {}) => ({
    enabled: true, canManage: false, today: '2026-12-29', leadDays: 30, questions: [], done: [], neverCall: [],
    missingBirthdays: { total: 0, items: [] },
    calls: [{ key: '5:2027-01-20', customerId: 5, name: '<b>QA</b> Family', phone: '+380000000001', temperature: 'warm',
        lastParty: null, neverCall: false, otherCards: [], history: [], entries: [entry('11', 'Alpha'), entry('12', 'Beta')] }], ...extra
});

function callsPage(answers) {
    const sent = [];
    const window = page('<a class="crm-tab" data-tab="calls" hidden></a><div id="tabCalls"></div>', 'js/customer-birthday-calls.js', {
        customerApiUrl: url => url, customerPayload: body => body, customerBusinessContext: () => 'event_genix',
        fetch: async (url, options) => {
            sent.push([options.method, url.split('/birthday-calls')[1], options.body && JSON.parse(options.body)]);
            return { ok: true, json: async () => answers(url) };
        }
    });
    window.CSS = { escape: value => value };
    return { window, sent, tab: window.document.querySelector('.crm-tab'), panel: window.document.getElementById('tabCalls') };
}

test('the tab stays hidden while the calls are off, except for those who can turn them on', async () => {
    for (const [state, hidden] of [
        [{ enabled: false, canManage: false }, true], [{ enabled: false, canManage: true }, false], [{ enabled: true, canManage: false }, false]
    ]) {
        const { tab } = callsPage(() => state);
        await settle();
        assert.equal(tab.hidden, hidden, JSON.stringify(state));
    }
});

test('an answer is saved for the chosen child only and names are escaped', async () => {
    const { window, sent, panel } = callsPage(url => (url.endsWith('/state') ? { enabled: true } : queue()));
    window.HTMLElement.prototype.scrollIntoView = () => {};
    await settle();
    await window.CustomerBirthdayCalls.load();
    assert.equal(panel.querySelector('h3 b'), null);
    const click = (action, value) => panel.querySelector(`[data-bcalls="${action}"][data-value="${value}"]`).click();
    click('pick', '12');
    click('result', 'refused');
    assert.equal(panel.querySelector('[data-bcalls="save"]').disabled, true, 'a reason is needed');
    click('reason', 'at_home');
    panel.querySelector('[data-bcalls="save"]').click();
    panel.querySelector('[data-bcalls="save"]')?.click();
    await settle();
    assert.deepEqual(sent.filter(([method]) => method === 'POST'), [['POST', '/answers', {
        customerId: 5, neverCall: false, answers: [{ key: '11', result: 'refused', refusalReason: 'at_home' }]
    }]], 'a second tap writes nothing');
});

test('"never call" is not offered as a checkbox again and is lifted by its own button; the other card is named', async () => {
    const data = queue();
    Object.assign(data.calls[0], { neverCall: true, otherCards: [{ customerId: 6, name: '<i>QA</i> Second' }] });
    const { window, sent, panel } = callsPage(url => (url.endsWith('/state') ? { enabled: true } : data));
    window.HTMLElement.prototype.scrollIntoView = () => {};
    await settle();
    await window.CustomerBirthdayCalls.load();
    panel.querySelector('[data-bcalls="result"][data-value="refused"]').click();
    assert.equal(panel.querySelector('[data-bcalls-never]'), null);
    assert.equal(panel.querySelector('a[href^="tel:"]'), null);
    assert.match(panel.textContent, /Просили більше ніколи не дзвонити/);
    assert.equal(panel.querySelector('.bcalls-other i'), null);
    assert.equal(panel.querySelector('[data-bcalls="card"][data-value="6"]').textContent, '<i>QA</i> Second');
    panel.querySelector('.bcalls-card [data-bcalls="allow"]').click();
    await settle();
    assert.deepEqual(sent.filter(([method]) => method === 'POST'), [['POST', '/allow', { customerId: 5 }]]);
});

test('"Чиє свято?" keeps the choice when the customer card is drawn again', async () => {
    const saved = [];
    const window = page('<div id="card"></div>', 'js/booking-party-child.js', {
        AppState: {},
        apiFetchWithAuthRetry: async (url, options) => {
            if (options.method === 'PUT') saved.push(JSON.parse(options.body));
            return { ok: true, json: async () => ({ enabled: true, choice: null, children: [{ childIds: [11, 13], name: 'Alpha' }, { childIds: [12], name: 'Beta' }] }) };
        }
    });
    const card = window.document.getElementById('card');
    const party = window.BookingPartyChild;
    await party.mount(card, 5);
    assert.equal(party.answer(5), null, 'nothing is sent until someone answers');
    card.querySelector('[data-party-child="0"]').click();
    card.innerHTML = '';
    await party.mount(card, 5);
    assert.equal(card.querySelector('[data-party-child="0"]').getAttribute('aria-pressed'), 'true');
    assert.equal(party.answer(6), null, 'another family');
    await party.save('BK-2026-0001', party.answer(5));
    assert.deepEqual(saved, [{ bookingId: 'BK-2026-0001', partyFor: { childIds: [11, 13], notBirthday: false } }]);
    card.querySelector('[data-party-child="none"]').click();
    assert.deepEqual(JSON.parse(JSON.stringify(party.answer(5))), { childIds: [], notBirthday: true });
});

test('both birthday messages to the team leave out families that asked never to call', () => {
    const source = read('services/scheduler.js').replace(/\r\n/g, '\n');
    for (const name of ['checkBirthdayGreetings', 'checkBirthdayReminders']) {
        const body = source.slice(source.indexOf(`async function ${name}()`)).split('\n}\n')[0];
        assert.match(body, /dropNeverCall\(pool, /, name);
    }
});
