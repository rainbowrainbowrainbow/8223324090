'use strict';

// Clients/leads audit stream S2: customer card, edit form and their routes.
// Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'js/customers-page.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'customers.html'), 'utf8');
const appCode = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const routeFile = path.join(root, 'routes/customers.js');
const routeSource = fs.readFileSync(routeFile, 'utf8');
const phone = require('../js/phone-normalize');

function block(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `${start} .. ${end}`);
    return source.slice(from, to);
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function cardHarness(t, extra = {}) {
    const dom = new JSDOM(`<input id="editPhone"><div id="editPhoneDuplicateHint" hidden></div>
        <div id="customerDetailContent"></div>`, { runScripts: 'outside-only', url: 'https://crm.test/customers' });
    t.after(() => dom.window.close());
    dom.window.localStorage.setItem('pzp_token', 'synthetic-token');
    const context = dom.getInternalVMContext();
    const notes = [];
    Object.assign(context, {
        URL,
        escapeHtml,
        customerBusinessContext: () => 'event_genix',
        currentCustomerUser: () => ({ id: 1 }),
        customerCrmContextHref: (p, params = {}) => `${p}?${new URLSearchParams(params)}`,
        leadCrmLinkForCustomer: id => `/sales-funnel?lead=${id}&businessContext=event_genix`,
        customerPipelineStageMeta: customer => ({ label: customer.leadPipelineStage === 'booked' ? 'Заброньовано' : 'Новий', cls: customer.leadPipelineStage || 'new' }),
        pickCustomerHeaderBooking: (bookings = []) => bookings[0] || null,
        customerBookingDateTimeText: booking => booking.date || '',
        customerBookingStatusLabel: status => ({ cancelled: 'Скасовано' })[status] || status,
        renderCustomerChildrenSection: () => '',
        formatDateOnly: value => value,
        formatDate: value => value || '',
        formatMoney: value => `${value} грн`,
        dateInputValue: value => String(value || '').slice(0, 10),
        guardCustomerWrite: () => true,
        showNotification: (message, type) => notes.push({ message, type }),
        customerApiUrl: value => value,

        loadCommunications: async () => [],
        CrmState: { editingId: null },
        ...extra
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'js/phone-normalize.js'), 'utf8'), context);
    vm.runInContext(block(page, 'function customerContextualizeHref(', 'function customerHeaderOmniTarget(')
        + block(page, 'function customerPhoneInfo(', 'function customerDialHref(')
        + block(page, 'let customerPhoneDuplicateSeq', 'function scheduleCustomerPhoneDuplicateCheck(')
        + block(page, 'function customerBookingProgramText(', 'function customerCertificateStatusLabel(')
        + block(page, 'const CUSTOMER_JOURNAL_TYPE_LABELS', '// C-19 (card and form)'), context);
    return { dom, context, notes };
}

test('phone shim normalises Ukrainian numbers and search digits', () => {
    assert.deepEqual(phone.normalizePhone('+38 (067) 000-00-01'), { digits: '380670000001', e164: '+380670000001', valid: true });
    assert.equal(phone.normalizePhone('067 000 00 01').digits, '380670000001');
    assert.equal(phone.normalizePhone('80670000001').digits, '380670000001');
    assert.equal(phone.normalizePhone('670000001').digits, '380670000001');
    assert.equal(phone.normalizePhone('12345').valid, false);
    assert.equal(phone.normalizePhone('12345').e164, null);
    assert.equal(phone.normalizePhone('Нема').valid, false);
    assert.equal(phone.normalizePhone('+48 512 345 678').e164, '+48512345678');
    assert.equal(phone.phoneSearchDigits('+380670000001'), '380670000001');
    assert.equal(phone.phoneSearchDigits('067 12'), '3806712');
    assert.equal(phone.phoneSearchDigits('4567'), '4567');
    assert.equal(phone.phoneSearchDigits(''), '');
});

test('browser phone port behaves exactly like services/phone.js', () => {
    const server = require('../services/phone');
    const cases = ['+38 (067) 000-00-01', '067 000 00 01', '80670000001', '670000001', '00380670000001', '380670000001',
        '+48 512 345 678', '0048512345678', '+380 67 000', '12345', '4567', '067 12', 'Нема', 'abc 0670000001', '', null,
        '+380670000001+', '38', '0', '067/000.00.01', '+1 (212) 555-0100', '0670000001 ext'];
    for (const raw of cases) {
        assert.deepEqual(phone.normalizePhone(raw), server.normalizePhone(raw), JSON.stringify(raw));
        assert.equal(phone.phoneSearchDigits(raw), server.phoneSearchDigits(raw), JSON.stringify(raw));
    }
});

test('X-09 source select is filled from the server catalogue and keeps a legacy value', async t => {
    const dom = new JSDOM('<select id="editSource" required><option value="">Оберіть</option><option value="instagram">Instagram</option></select>', { runScripts: 'outside-only', url: 'https://crm.test/customers' });
    t.after(() => dom.window.close());
    dom.window.localStorage.setItem('pzp_token', 'synthetic-token');
    const context = dom.getInternalVMContext();
    const calls = [];
    Object.assign(context, {
        escapeHtml,
        customerBusinessContext: () => 'event_genix',
        customerApiUrl: value => value + '?businessContext=event_genix',
        getCustomerSourceLabel: value => value === 'turbo' ? 'Турбо' : value,
        fetch: async url => { calls.push(url); return { ok: true, json: async () => ({ success: true, options: [{ key: 'instagram', label: 'Instagram' }, { key: 'friends', label: 'Друзі' }, { key: 'unknown', label: 'Не вказано' }] }) }; }
    });
    vm.runInContext(block(page, '// X-09: the source list comes', 'function customerBookingProgramText('), context);
    const select = dom.window.document.getElementById('editSource');
    select.innerHTML += '<option value="turbo">turbo</option>';
    select.value = 'turbo';
    assert.equal(await context.refreshCustomerSourceCatalog(), true);
    assert.deepEqual([...select.options].map(option => option.value), ['', 'instagram', 'friends', 'turbo']);
    assert.equal(select.options[0].textContent, 'Оберіть');
    assert.equal(select.value, 'turbo');
    assert.equal(select.options[3].textContent, 'Турбо');
    await context.refreshCustomerSourceCatalog();
    assert.deepEqual(calls, ['/api/customers/source-catalog?businessContext=event_genix'], 'catalogue is cached per business');

    context.customerBusinessContext = () => 'maysternya_doli';
    context.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
    assert.equal(await context.refreshCustomerSourceCatalog(), false);
    assert.equal(select.options.length, 4, 'static options stay when the catalogue is unavailable');
});

test('C-01 duplicate hint matches normalised phones and skips the edited customer', t => {
    const h = cardHarness(t);
    const rows = [
        { id: 7, name: 'Синтетична родина', phone: '067 000 00 01' },
        { id: 8, name: 'Інша родина', phone: '+380670000099' },
        { id: 9, name: 'Та сама', phone: '+380670000001' }
    ];
    const found = h.context.findCustomerPhoneDuplicates('+38 067 000 00 01', rows, 9);
    assert.deepEqual(Array.from(found, row => row.id), [7]);
    assert.equal(h.context.findCustomerPhoneDuplicates('123', rows).length, 0);
    h.context.renderCustomerPhoneDuplicateHint(found);
    const hint = h.dom.window.document.getElementById('editPhoneDuplicateHint');
    assert.equal(hint.hidden, false);
    assert.match(hint.textContent, /Такий клієнт уже є: Синтетична родина/);
    assert.equal(hint.querySelector('[data-customer-duplicate-open]').dataset.customerDuplicateOpen, '7');
    h.context.renderCustomerPhoneDuplicateHint([]);
    assert.equal(hint.hidden, true);
});

test('C-01 duplicate lookup queries the search endpoint with digits only', async t => {
    const calls = [];
    const h = cardHarness(t, {
        fetch: async url => {
            calls.push(url);
            return { ok: true, json: async () => [{ id: 7, name: 'Синтетична родина', phone: '0670000001' }] };
        }
    });
    const found = await h.context.checkCustomerPhoneDuplicate('+380 67 000 00 01');
    assert.equal(found.length, 1);
    assert.deepEqual(calls, ['/api/customers/search?q=670000001']);
    assert.equal(h.dom.window.document.getElementById('editPhoneDuplicateHint').hidden, false);
});

test('C-05 booking rows open the canonical booking card and prefer the program name', t => {
    const h = cardHarness(t);
    const customer = { id: 5, businessContext: 'event_genix' };
    const markup = h.context.renderCustomerBookingRow({ id: 'BK-1', date: '2026-12-20', programName: 'Пірати', label: 'PIR', room: 'Зала 1', status: 'cancelled', price: 4500 }, customer, true);
    const doc = new JSDOM(markup).window.document;
    const link = doc.querySelector('a.customer-booking-row');
    const url = new URL(link.getAttribute('href'), 'https://crm.test');
    assert.equal(url.pathname, '/');
    assert.equal(url.searchParams.get('open'), 'booking-details');
    assert.equal(url.searchParams.get('booking'), 'BK-1');
    assert.equal(url.searchParams.get('date'), '2026-12-20');
    assert.equal(doc.querySelector('.customer-booking-program').textContent, 'Пірати');
    assert.equal(doc.querySelector('.customer-booking-status').textContent, 'Скасовано');
    assert.equal(doc.querySelector('.customer-booking-price').textContent, '4500 грн');
    assert.match(link.getAttribute('aria-label'), /^Відкрити бронювання: /);
    const hidden = new JSDOM(h.context.renderCustomerBookingRow({ id: 'BK-2', label: 'PIR', status: 'confirmed', price: 10 }, customer, false)).window.document;
    assert.equal(hidden.querySelector('.customer-booking-program').textContent, 'PIR');
    assert.equal(hidden.querySelector('.customer-booking-price'), null);
    assert.equal(hidden.querySelector('.customer-booking-status'), null);
});

test('C-05 timeline deep link only calls showBookingDetails', () => {
    const start = appCode.indexOf("open === 'booking-details'");
    assert.ok(start > 0);
    const snippet = appCode.slice(start, start + 700);
    assert.match(snippet, /url\.searchParams\.delete\('booking'\)/);
    assert.match(snippet, /_openLinkedBooking\(bookingDetailsId\)/);
    assert.doesNotMatch(snippet, /bookingDetails'\)\.innerHTML|#bookingDetails/);
});

test('a link to a booking opens its card after a redraw of the timeline, but not over what the person opened meanwhile', async () => {
    const cut = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
    const timeline = fs.readFileSync(path.join(root, 'js/timeline.js'), 'utf8');
    const code = cut(appCode, 'function _checkAutoOpen()', 'function loadPreferences()')
        + cut(timeline, 'function timelineStaleRequestError(', 'function beginTimelineRenderRequest(');
    const openLink = async ({ read = () => null, lines = () => null, show = () => null }) => {
        const { document } = new JSDOM('<div id="timelineScroll"><b></b></div><div id="bookingModal" class="hidden"></div><div id="bookingPanel" class="hidden"></div>').window;
        const AppState = { selectedDate: '2027-01-02' };
        const person = {
            opens: id => document.getElementById(id).classList.remove('hidden'),
            presses: () => document.querySelector('#timelineScroll b').click(), goes: () => { AppState.selectedDate = '2027-01-03'; }
        };
        const count = { read: 0, lines: 0, show: 0 };
        let opening;
        const step = (name, act) => async () => {
            const failure = await act(++count[name], person);
            if (failure === 'stale') throw context.timelineStaleRequestError({});
            if (failure) throw new Error(failure);
        };
        const context = vm.createContext({ URL, URLSearchParams, AppState, document, history: { replaceState() {} }, timelineDateKey: String,
            window: { location: { search: '?open=booking-details&booking=BK-1', href: 'https://crm.test/?open=booking-details&booking=BK-1' } },
            setTimeout: callback => { opening = callback(); },
            getBookingsForDate: step('read', read), getLinesForDate: step('lines', lines), showBookingDetails: step('show', show) });
        vm.runInContext(code, context);
        context._checkAutoOpen();
        const error = await Promise.resolve(opening).then(() => null, reason => reason.message);
        return { ...count, error };
    };
    const stale = until => call => (call <= until ? 'stale' : null);
    assert.deepEqual(await openLink({}), { read: 1, lines: 1, show: 1, error: null });
    assert.deepEqual(await openLink({ read: stale(2) }), { read: 3, lines: 1, show: 1, error: null });
    assert.deepEqual(await openLink({ lines: stale(1) }), { read: 2, lines: 2, show: 1, error: null });
    assert.deepEqual(await openLink({ show: stale(1) }), { read: 2, lines: 2, show: 2, error: null });
    assert.deepEqual(await openLink({ read: () => 'offline' }), { read: 1, lines: 0, show: 0, error: 'offline' }, 'another failure is not repeated');
    assert.equal((await openLink({ read: stale(99) })).read, 5, 'it does not go on for ever');

    for (const [what, act] of Object.entries({
        'another card': person => person.opens('bookingModal'), 'a form': person => person.opens('bookingPanel'),
        'another booking, its card is not there yet': person => person.presses(), 'another day': person => person.goes()
    })) {
        assert.equal((await openLink({ read: (call, person) => { act(person); return 'stale'; } })).read, 1, `${what}: no new read`);
        for (const during of ['read', 'lines']) {
            assert.equal((await openLink({ [during]: (call, person) => { act(person); } })).show, 0, `${what}, opened during ${during}`);
        }
        assert.equal((await openLink({ read: (call, person) => { if (call === 2) act(person); return call === 1 ? 'stale' : null; } })).show, 0, `${what}, opened while it reads again`);
    }
});

test('C-04 nearest celebration block shows only a planned booking', t => {
    const h = cardHarness(t);
    const empty = h.context.renderCustomerCardEventBlock({ id: 1, bookings: [{ id: 'old', date: '2025-01-01' }] });
    assert.match(empty, /Запланованих свят немає/);
    const outside = h.context.renderCustomerCardEventBlock({ id: 1, bookings: [], nextBookingDate: '2027-01-02' }, false);
    assert.match(outside, /2027-01-02/);
    const planned = h.context.renderCustomerCardEventBlock({ id: 1, bookings: [{ id: 'next', date: '2027-01-02', programName: 'Казка' }], nextBookingDate: '2027-01-02' });
    assert.match(planned, /booking=next/);
    assert.match(h.context.renderCustomerCardEventBlock({ id: 1 }, true), /Найближчий запис/);
});

test('X-05 leads block lists linked leads with stage and celebration date', t => {
    const h = cardHarness(t);
    const markup = h.context.renderCustomerCardNotesLeadsBlock({
        id: 3,
        notes: 'Синтетична нотатка',
        leadLinks: [{ id: 101, pipelineStage: 'booked', eventDate: '2027-02-03' }, { id: 99, pipelineStage: 'new', createdAt: '2026-11-01' }]
    });
    const doc = new JSDOM(markup).window.document;
    const links = [...doc.querySelectorAll('.customer-lead-link')];
    assert.equal(links.length, 2);
    assert.match(links[0].getAttribute('href'), /lead=101/);
    assert.equal(links[0].querySelector('.customer-lead-stage').textContent, 'Заброньовано');
    assert.equal(links[0].querySelector('.customer-lead-date').textContent, 'свято 2027-02-03');
    assert.equal(doc.querySelector('.customer-card-note-pinned').textContent, 'Синтетична нотатка');
    assert.equal(doc.querySelector('label[for="customerNoteInput"]').textContent, 'Нова нотатка');
    const fallback = new JSDOM(h.context.renderCustomerCardNotesLeadsBlock({ id: 3, leadId: 55, leadPipelineStage: 'new' })).window.document;
    assert.match(fallback.querySelector('.customer-lead-link').getAttribute('href'), /lead=55/);
    assert.match(h.context.renderCustomerCardNotesLeadsBlock({ id: 3 }), /Лідів немає/);
});

function noteForm(h) {
    const content = h.dom.window.document.getElementById('customerDetailContent');
    content.innerHTML = h.context.renderCustomerCardNotesLeadsBlock({ id: 4 });
    return content.querySelector('[data-customer-note-form="4"]');
}

test('C-11 empty note is blocked locally with a Ukrainian error', async t => {
    let fetched = 0;
    const h = cardHarness(t, { fetch: async () => { fetched += 1; } });
    const form = noteForm(h);
    form.querySelector('textarea').value = '   ';
    assert.equal(await h.context.submitCustomerNote(4, form), false);
    assert.equal(fetched, 0);
    assert.equal(form.querySelector('.customer-note-error').textContent, 'Напишіть текст нотатки');
    assert.equal(form.querySelector('textarea').getAttribute('aria-invalid'), 'true');
});

test('C-11 failed save keeps the text and never shows a raw server message', async t => {
    const h = cardHarness(t, { fetch: async () => ({ ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) }) });
    const form = noteForm(h);
    form.querySelector('textarea').value = 'Передзвонити в пʼятницю';
    assert.equal(await h.context.submitCustomerNote(4, form), false);
    assert.equal(form.querySelector('textarea').value, 'Передзвонити в пʼятницю');
    assert.equal(form.querySelector('.customer-note-error').textContent, 'Нотатку не збережено. Спробуйте ще раз.');
    assert.equal(h.notes.at(-1).type, 'error');
    assert.equal(form.querySelector('button[type="submit"]').disabled, false);
});

test('C-11 successful save clears the field and refreshes the journal', async t => {
    const posted = [];
    const h = cardHarness(t, {
        fetch: async (url, options) => {
            posted.push({ url, body: JSON.parse(options.body) });
            return { ok: true, status: 200, json: async () => ({ success: true }) };
        },
        loadCommunications: async () => [{ type: 'note', summary: 'Синтетичний запис', created_at: '2026-12-11', created_by_name: 'Тест' }]
    });
    const form = noteForm(h);
    form.querySelector('textarea').value = '  Синтетичний запис ';
    assert.equal(await h.context.submitCustomerNote(4, form), true);
    assert.equal(posted[0].url, '/api/customers/4/communications');
    assert.equal(posted[0].body.summary, 'Синтетичний запис');
    assert.equal(form.querySelector('textarea').value, '');
    const journal = h.dom.window.document.getElementById('detailComms');
    assert.match(journal.textContent, /Нотатка/);
    assert.match(journal.textContent, /Синтетичний запис/);
    assert.match(h.context.renderCustomerJournal(null), /Нотатки не завантажились/);
    assert.match(h.context.renderCustomerJournal([]), /Нотаток ще немає/);
});

test('C-18 and C-19 modals are labelled dialogs with a required source field', () => {
    const doc = new JSDOM(html).window.document;
    for (const id of ['customerDetailModal', 'customerEditModal']) {
        const dialog = doc.getElementById(id);
        assert.equal(dialog.tagName, 'DIALOG');
        assert.equal(dialog.getAttribute('aria-modal'), 'true');
        assert.ok(dialog.getAttribute('aria-labelledby'));
        assert.equal(dialog.querySelector('.modal-close').tagName, 'BUTTON');
    }
    const source = doc.getElementById('editSource');
    assert.equal(source.required, true);
    assert.equal(source.options[0].value, '');
    assert.equal(doc.querySelector('label[for="editSource"]').textContent.trim(), 'Звідки дізналися *');
    assert.equal(doc.getElementById('editInstagram'), null);
    assert.equal(doc.getElementById('editSocialIdentities'), null);
    assert.ok(doc.getElementById('editChannelsList'));
    const actions = [...doc.querySelectorAll('#customerEditModal .customer-edit-actions button')].map(button => button.id);
    assert.deepEqual(actions, ['cancelEditBtn', 'saveCustomerBtn']);
    assert.match(page, /setCustomerEditFieldError\('editSource', 'Оберіть, звідки дізналися'\)/);
});

const nativeRequire = createRequire(routeFile);

function routeHarness(state) {
    const auth = nativeRequire('../middleware/auth');
    const module = { exports: {} };
    const db = {
        pool: {
            async connect() { throw new Error('No client expected'); },
            async query(sql, params) {
                state.queries.push({ sql: String(sql), params });
                if (String(sql).includes('SELECT id FROM customers WHERE id = $1')) return { rows: state.customerExists ? [{ id: 4 }] : [] };
                if (String(sql).includes('INSERT INTO communication_log')) return { rows: [{ id: 1, summary: params[3] }] };
                throw new Error('Unexpected query');
            }
        }
    };
    vm.runInNewContext(routeSource, {
        module,
        exports: module.exports,
        require(id) {
            if (id === '../db') return db;
            if (id === '../middleware/auth') {
                return {
                    ...auth,
                    authenticateToken(req, res, next) {
                        req.user = { id: 1, role: 'admin' };
                        next();
                    }
                };
            }
            if (id === '../utils/logger') return { createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) };
            return nativeRequire(id);
        },
        Buffer, console, process, setTimeout, clearTimeout
    }, { filename: routeFile });
    return module.exports;
}

test('C-11 notes route rejects empty and oversize notes in Ukrainian and trims the text', async t => {
    const state = { queries: [], customerExists: true };
    const app = express();
    app.use(express.json());
    app.use('/api/customers', routeHarness(state));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/customers/4/communications?businessContext=event_genix`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });

    let res = await post({ type: 'note', summary: '   ' });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Напишіть текст нотатки', code: 'NOTE_EMPTY' });
    res = await post({ type: 'note', summary: 'х'.repeat(2001) });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'NOTE_TOO_LONG');
    assert.equal(state.queries.length, 0);

    res = await post({ type: 'note', summary: '  Синтетична нотатка  ' });
    assert.equal(res.status, 200);
    assert.equal(state.queries.at(-1).params[3], 'Синтетична нотатка');

    state.customerExists = false;
    res = await post({ type: 'note', summary: 'Інша' });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error, 'Клієнта не знайдено');
});

test('X-04 latest lead is resolved per customer from links within the same business', async () => {
    const context = {};
    vm.runInNewContext(`const DEFAULT_BUSINESS_CONTEXT = 'event_genix'; const pool = null;\n`
        + block(routeSource, 'const CUSTOMER_LATEST_LEAD_SQL', "router.get('/', async")
        + '\nthis.loadCustomerLatestLeads = loadCustomerLatestLeads; this.applyCustomerLatestLead = applyCustomerLatestLead; this.sql = CUSTOMER_LATEST_LEAD_SQL;', context);
    assert.match(context.sql, /FROM lead_customer_links lcl/);
    assert.match(context.sql, /lcl\.business_context = COALESCE\(c\.business_context/);
    assert.match(context.sql, /COALESCE\(l\.business_context, 'event_genix'\) = COALESCE\(c\.business_context, 'event_genix'\)/);
    assert.match(context.sql, /ORDER BY c\.id, candidate\.link_rank, candidate\.link_updated_at DESC NULLS LAST/);

    const calls = [];
    const db = { query: async (sql, params) => { calls.push(params); return { rows: [{ customer_id: 10, lead_id: 101, pipeline_stage: 'booked', status: 'new' }] }; } };
    const latest = await context.loadCustomerLatestLeads([10, '10', 0, 'x', 11], db);
    assert.equal(JSON.stringify(calls), JSON.stringify([[[10, 11]]]));
    assert.equal(latest.get(10).leadPipelineStage, 'booked');
    assert.equal((await context.loadCustomerLatestLeads([], db)).size, 0);

    const linked = context.applyCustomerLatestLead({ id: 10, leadId: 5 }, latest.get(10));
    assert.equal(linked.leadId, 101);
    const stale = context.applyCustomerLatestLead({ id: 11, leadId: 77, leadPipelineStage: 'booked' }, undefined);
    assert.equal(stale.leadId, null);
    assert.equal(stale.leadPipelineStage, null);
});

test('X-05 customer detail returns linked leads from lead_customer_links with an event date', () => {
    const start = routeSource.indexOf("router.get('/:id'");
    const detail = routeSource.slice(start, routeSource.indexOf('\nrouter.', start + 20));
    assert.match(detail, /lead_customer_links/);
    assert.match(detail, /lead_event_preferences/);
    assert.match(detail, /eventDate/);
    assert.match(detail, /LIMIT 20/);
    assert.doesNotMatch(routeSource, /Ð|Ñ/, 'no mojibake in route messages');
});
