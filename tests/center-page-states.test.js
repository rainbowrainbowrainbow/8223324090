'use strict';

// The Center must tell "nothing here" from "could not load", keep typed data on a
// failed save and never show raw action codes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'center-page.js'), 'utf8').replace(/\r\n/g, '\n');

function slice(startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    const end = source.indexOf(endMarker, start + 1);
    assert.ok(start >= 0 && end > start, `source between "${startMarker}" and "${endMarker}" exists`);
    return source.slice(start, end);
}

function loadContext(html, globals = {}, parts = [], exported = []) {
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only', url: 'https://crm.test/center' });
    const context = dom.getInternalVMContext();
    Object.assign(context, {
        getAuthHeaders: () => ({}),
        centerScopedApiUrl: value => value,
        centerApiFailure: (payload, message) => { throw new Error(payload.error || message); },
        ...globals
    });
    vm.runInContext([
        slice('function centerPlural(', 'function timeAgo('),
        slice('function escapeHtml(', 'function setBadgeCount('),
        slice('function setBadgeCount(', '\nfunction '),
        ...parts,
        ...exported.map(name => `this.${name} = ${name};`)
    ].join('\n'), context);
    return { context, document: dom.window.document };
}

const response = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('Center plural forms follow Ukrainian rules', () => {
    const { context } = loadContext('', {}, [], ['centerCount']);
    const forms = [1, 2, 5, 11, 12, 21, 22, 25, 111].map(n => context.centerCount(n, 'день', 'дні', 'днів'));
    assert.deepEqual(forms, ['1 день', '2 дні', '5 днів', '11 днів', '12 днів', '21 день', '22 дні', '25 днів', '111 днів']);
});

test('hot leads separate a failed load from an empty list and mark a capped count', async () => {
    const html = '<span id="hotLeadsCount"></span><div id="hotLeadsList"></div>';
    const parts = [slice('function hotLeadWaitingText(', 'async function updateLeadStatus(')];
    let reply = response({ error: 'x' }, 500);
    const { context, document } = loadContext(html, { fetch: async () => reply }, parts, ['loadHotLeads']);
    const list = document.getElementById('hotLeadsList');

    await context.loadHotLeads();
    assert.match(list.textContent, /не завантажились/);

    reply = response({ success: true, leads: [] });
    await context.loadHotLeads();
    assert.match(list.textContent, /Немає гарячих лідів/);

    reply = response({ success: true, leads: Array.from({ length: 50 }, (_, id) => ({ id, client_name: 'QA', hours_waiting: 72 })) });
    await context.loadHotLeads();
    assert.equal(document.getElementById('hotLeadsCount').textContent, '50+');
    assert.match(list.textContent, /Без відповіді 3 дні/);
});

test('manager table reports a refused request instead of "no data"', async () => {
    const id = slice('async function loadConversion(', '\n}\n').match(/getElementById\('([^']+)'\)/)[1];
    const { context, document } = loadContext(`<div id="${id}"></div>`, {
        fetch: async () => response({ success: false }, 403), centerLastSevenDays: () => Array(7).fill('2026-12-23')
    }, [`${slice('async function loadConversion(', '\n}\n')}\n}`], ['loadConversion']);
    await context.loadConversion();
    assert.match(document.getElementById(id).textContent, /не завантажились/);
});

test('adding a lead keeps the typed values after a failure and confirms only a real save', async () => {
    const replies = [response({ error: 'Збій' }, 500), response({ success: true })];
    let submit;
    const notices = [];
    let reloads = 0;
    const { context, document } = loadContext('<button id="addLeadBtn"></button>', {
        AbortSignal,
        fetch: async () => replies.shift(),
        formModal: async (_title, _fields, options) => {
            const values = { name: 'QA', phone: '000' };
            submit = async () => options.save(values);
            assert.equal((await submit()).success, false);
            assert.deepEqual(notices, []);
            assert.equal(reloads, 0);
            assert.equal((await submit()).success, true);
            return values;
        },
        showNotification: (message, type) => notices.push(type),
        loadCenterSection: async () => { reloads += 1; }
    }, [slice('function initAddLeadBtn(', 'async function loadConversion(')], ['initAddLeadBtn']);
    context.initAddLeadBtn();
    document.getElementById('addLeadBtn').click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(notices, ['success']);
    assert.equal(reloads, 1);
});

test('event log shows words for known, unknown and malformed actions', () => {
    const { context } = loadContext('', {}, [slice('function centerBookingStatusLabel(', 'function renderEventLog(')], ['centerEventLabel', 'centerBookingStatusLabel']);
    assert.match(context.centerEventLabel('afisha_import'), /Афіша/);
    for (const code of ['some_new_edit', 'brand_new', '', null, '<b>x</b>']) {
        const label = context.centerEventLabel(code);
        assert.ok(label && !/[a-z_<]/.test(label), `${code} -> ${label}`);
    }
    assert.equal(context.centerBookingStatusLabel('cancelled'), 'скасовано');
});
