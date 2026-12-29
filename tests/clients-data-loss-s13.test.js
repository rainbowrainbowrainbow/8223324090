'use strict';

// Card 13: saving a customer must not lose children, their provenance or the source.
// Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const express = require('express');
const { JSDOM } = require('jsdom');
const { replaceCustomerChildren } = require('../services/customerChildren');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const routeFile = path.join(root, 'routes/customers.js');

function page(t, businessContext = 'event_genix') {
    const dom = new JSDOM(read('customers.html'), {
        runScripts: 'outside-only', url: `https://crm.test/customers?businessContext=${businessContext}`
    });
    t.after(() => dom.window.close());
    const context = dom.getInternalVMContext();
    context.PhoneNormalize = require('../js/phone-normalize');
    context.customerChannelIssue = require('../js/customer-channel-validation');
    context.LeadDictionary = require('../js/lead-dictionary');
    const add = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, options) => {
        if (type !== 'DOMContentLoaded') add(type, listener, options);
    };
    vm.runInContext(read('js/customers-page.js') + '\nthis.__state = () => CrmState;', context, { filename: 'js/customers-page.js' });
    dom.window.document.addEventListener = add;
    const notices = [];
    Object.assign(context, {
        AppState: { currentUser: { id: 1, role: 'manager' } },
        showNotification: (...args) => notices.push(args),
        canAccess: () => true,
        guardCustomerWrite: () => true,
        canCreateCustomer: () => true,
        customerBusinessContext: () => businessContext
    });
    return { dom, context, doc: dom.window.document, state: context.__state(), notices };
}

function customersApi(t, client) {
    const nativeRequire = createRequire(routeFile);
    const auth = nativeRequire('../middleware/auth');
    const module = { exports: {} };
    vm.runInNewContext(read('routes/customers.js'), {
        module, exports: module.exports, Buffer, console, process, setTimeout, clearTimeout,
        require(id) {
            if (id === '../db') return { pool: { connect: async () => client, query: client.query } };
            if (id === '../middleware/auth') {
                return { ...auth, authenticateToken(req, res, next) { req.user = { id: 1, role: 'admin' }; next(); } };
            }
            if (id === '../utils/logger') return { createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) };
            return nativeRequire(id);
        }
    }, { filename: routeFile });
    const app = express();
    app.use(express.json());
    app.use('/api/customers', module.exports);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    return async (method, url, body) => {
        if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
        return fetch(`http://127.0.0.1:${server.address().port}/api/customers${url}`, {
            method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
    };
}

const childRow = (id, extra = {}) => ({
    id, business_context: 'event_genix', customer_id: 4, lead_id: null, booking_id: null,
    name: `QA Child ${id}`, birthday: null, age_snapshot: null, note: null,
    source_kind: 'customer_api', source_payload: {}, sort_order: id, dietary_tags: [], dietary_note: null,
    ...extra
});

/** A tiny customer_children table that understands only the statements the service sends. */
function childrenTable(initial) {
    let rows = initial.map(row => ({ ...row }));
    const writes = [];
    return {
        writes,
        rows: () => rows,
        async query(text, params = []) {
            if (/^\s*DELETE FROM customer_children/i.test(text)) {
                writes.push('delete');
                const ids = /ANY\(\$3/.test(text) ? params[2].map(Number) : null;
                rows = rows.filter(row => ids && !ids.includes(Number(row.id)));
            } else if (/^\s*UPDATE customer_children/i.test(text)) {
                writes.push('update');
                const row = rows.find(item => Number(item.id) === Number(params[0]));
                Object.assign(row, {
                    name: params[3], birthday: params[4], age_snapshot: params[5], note: params[6],
                    source_kind: params[7], source_payload: JSON.parse(params[8]), dietary_tags: params[9], dietary_note: params[10]
                });
            } else if (/^\s*INSERT INTO customer_children/i.test(text)) {
                writes.push('insert');
                rows.push(childRow(100 + rows.length, {
                    lead_id: params[2], booking_id: params[3], name: params[4], birthday: params[5], age_snapshot: params[6],
                    note: params[7], source_kind: params[8], source_payload: JSON.parse(params[9]), sort_order: params[10],
                    dietary_tags: params[11], dietary_note: params[12]
                }));
            }
            return { rows: rows.slice().sort((a, b) => a.sort_order - b.sort_order || a.id - b.id) };
        }
    };
}

const saveAll = (db, children) => replaceCustomerChildren(4, children, 'event_genix', {
    sourceKind: 'customer_api', source: 'customers.update', requireName: true, replaceAllForCustomer: true
}, { db });

test('П7-01 editing a customer with a system source keeps that source', t => {
    const { context, doc } = page(t);
    for (const source of ['lead', 'import', 'booking']) {
        context.openEditModal({ id: 4, name: 'QA Client', source, children: [], tags: [] });
        const select = doc.getElementById('editSource');
        assert.equal(select.value, source);
        assert.ok(select.selectedOptions[0].textContent.trim());
    }
});

test('П7-02 children review keeps allergies and rows that only have an allergy', t => {
    const { context, state } = page(t);
    state.childrenReview = { items: [{
        customerId: 4, name: 'QA Client', sourceChildIds: [1, 2], issueCodes: [],
        sources: [
            { id: 1, name: 'QA Child', dietaryTags: ['nuts'], dietaryNote: 'QA note', issueCodes: [] },
            { id: 2, name: null, dietaryTags: ['gluten'], dietaryNote: null, issueCodes: [] }
        ]
    }] };
    context.startChildrenReviewEditor(4);
    const children = JSON.parse(JSON.stringify(state.childrenReviewEditor.children));
    assert.equal(children.length, 2);
    assert.deepEqual(children[0].dietaryTags, ['nuts']);
    assert.equal(children[0].dietaryNote, 'QA note');
    assert.deepEqual(children[1].dietaryTags, ['gluten']);
    assert.equal(context.normalizeChildrenReviewEditorChildren(children).length, 2);
});

test('П7-03 saving unchanged children writes nothing and keeps review history', async () => {
    const db = childrenTable([
        childRow(1, { lead_id: 7, source_kind: 'lead_celebrant', dietary_tags: ['nuts'] }),
        childRow(2, { source_payload: { manual_review: { status: 'resolved', superseded: true } } })
    ]);
    await saveAll(db, [{ name: 'QA Child 1', dietaryTags: ['nuts'] }]);
    assert.deepEqual(db.writes, []);
    assert.deepEqual(db.rows().map(row => row.id), [1, 2]);
    assert.equal(db.rows()[0].lead_id, 7);
});

test('П7-03 an edit updates the same row, removes only the removed child and appends the new one', async () => {
    const db = childrenTable([
        childRow(1, { lead_id: 7, booking_id: 'BK-QA', source_kind: 'lead_celebrant', source_payload: { celebrant_index: 0 } }),
        childRow(2),
        childRow(3, { source_payload: { manual_review: { superseded: true } } })
    ]);
    await saveAll(db, [{ id: 1, name: 'QA Renamed', note: 'QA note' }, { name: 'QA New' }]);
    assert.deepEqual(db.writes, ['delete', 'update', 'insert']);
    const [first, history, added] = db.rows();
    assert.equal(first.id, 1);
    assert.equal(first.name, 'QA Renamed');
    assert.equal(first.lead_id, 7);
    assert.equal(first.booking_id, 'BK-QA');
    assert.equal(first.source_payload.previous_source_kind, 'lead_celebrant');
    assert.deepEqual(first.source_payload.previous_source_payload, { celebrant_index: 0 });
    assert.equal(history.id, 3);
    assert.equal(added.name, 'QA New');
    assert.ok(added.sort_order > 3);
});

test('П7-03 an id of another customer row never becomes an update target', async () => {
    const db = childrenTable([childRow(1)]);
    await saveAll(db, [{ id: 999, name: 'QA Child 1' }]);
    assert.deepEqual(db.writes, []);
});

test('П7-04 the Maysternya form does not send child fields', async t => {
    const { context, notices } = page(t, 'maysternya_doli');
    assert.equal(context.isMaysternyaCustomerContext(), true);
    let sent;
    Object.assign(context, {
        validateCustomerContacts: () => true,
        saveCustomer: async data => { sent = data; return { error: 'stop' }; }
    });
    context.openEditModal({ id: 4, name: 'QA Client', source: 'instagram', children: [{ id: 1, name: 'QA Child' }], tags: [] });
    await context.handleSave();
    assert.ok(sent, JSON.stringify(notices));
    for (const field of ['children', 'childName', 'childBirthday']) assert.equal(field in sent, false, field);
});

test('П7-04 PUT without child fields leaves saved children and the snapshot alone', async t => {
    const queries = [];
    const row = { id: 4, name: 'QA Client', business_context: 'event_genix', child_name: 'QA Child', child_birthday: null };
    const request = customersApi(t, {
        release() {},
        async query(sql, params) {
            queries.push({ sql: String(sql), params });
            if (/^\s*SELECT phone FROM customers\s+WHERE[\s\S]+FOR UPDATE\s*$/i.test(sql)) return { rows: [{ phone: '+380500000001' }], rowCount: 1 };
            if (/^\s*UPDATE customers/i.test(sql)) return { rows: [row] };
            if (/^\s*SELECT[\s\S]*FROM customer_children/i.test(sql)) return { rows: [childRow(1)] };
            return { rows: [], rowCount: 0 };
        }
    });
    const res = await request('PUT', '/4?businessContext=event_genix', { name: 'QA Client', source: 'instagram' });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(queries.filter(item => /^\s*(INSERT INTO|DELETE FROM|UPDATE) customer_children/i.test(item.sql)), []);
    const update = queries.find(item => /^\s*UPDATE customers/i.test(item.sql));
    assert.match(update.sql, /child_name=COALESCE\(\$4, child_name\)/);
    assert.equal((await res.json()).children.length, 1);

    queries.length = 0;
    await request('PUT', '/4?businessContext=event_genix', { name: 'QA Client', source: 'instagram', children: [] });
    assert.ok(queries.some(item => /^\s*DELETE FROM customer_children/i.test(item.sql)), 'an explicit empty list still clears');
});

const kyivDay = shift => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date(Date.now() + shift * 86400000));

test('NEW-DOB the API rejects a new future birthday and leaves an old bad one alone', async t => {
    const queries = [];
    let stored = [childRow(1, { birthday: '2099-05-01' })];
    let legacyBirthday = null;
    const request = customersApi(t, {
        release() {},
        async query(sql, params) {
            queries.push(String(sql).trim());
            if (/^\s*SELECT phone FROM customers\s+WHERE[\s\S]+FOR UPDATE\s*$/i.test(sql)) return { rows: [{ phone: '+380500000001' }], rowCount: 1 };
            if (/^\s*(UPDATE|INSERT INTO) customers/i.test(sql)) return { rows: [{ id: 4, name: 'QA Client', business_context: 'event_genix' }] };
            if (/^\s*SELECT child_birthday, child_name\s+FROM customers/i.test(sql)) return { rows: [{ child_birthday: legacyBirthday, child_name: 'QA Child 1' }] };
            if (/^\s*SELECT[\s\S]*FROM customer_children/i.test(sql)) return { rows: stored };
            return { rows: [], rowCount: 0 };
        }
    });
    const save = (method, url, extra) => {
        queries.length = 0;
        return request(method, `${url}?businessContext=event_genix`, { name: 'QA Client', phone: '+380500000001', source: 'instagram', ...extra });
    };
    const child = birthday => ({ children: [{ id: 1, name: 'QA Child 1', birthday }] });

    for (const [method, url, body] of [
        ['PUT', '/4', child(kyivDay(1))],
        ['POST', '', child(kyivDay(1))],
        ['PUT', '/4', { childName: 'QA Child 1', childBirthday: kyivDay(1) }]
    ]) {
        const res = await save(method, url, body);
        assert.equal(res.status, 400, `${method} ${JSON.stringify(body)}`);
        const error = await res.json();
        assert.equal(error.code, 'VALIDATION_BIRTHDAY_FUTURE');
        assert.match(error.error, /не може бути в майбутньому/);
        assert.equal(queries.some(sql => /^(UPDATE|INSERT|DELETE)/i.test(sql)), false, 'nothing is written');
    }
    for (const birthday of [kyivDay(0), '2020-02-29', '2099-05-01']) {
        const res = await save('PUT', '/4', child(birthday));
        assert.equal(res.status, 200, `${birthday}: ${await res.clone().text()}`);
    }
    for (const birthday of ['2021-02-29', `${kyivDay(0)}T10:00:00Z`]) {
        assert.equal((await save('PUT', '/4', child(birthday))).status, 400, birthday);
    }
    const old = child('2099-05-01').children[0];
    const extra = { name: 'Other', birthday: old.birthday };
    for (const children of [[old, extra], [old, { ...extra, id: 1 }], [{ ...old, birthday: null }, { ...extra, id: 1 }],
        [extra], [{ ...old, id: 99 }]]) {
        assert.equal((await save('PUT', '/4', { children })).status, 400, 'REL47-DOB-01');
        assert.equal(queries.some(sql => /^(UPDATE|INSERT|DELETE)/i.test(sql)), false);
    }
    stored = [];
    legacyBirthday = '2099-05-01';
    const snapshot = { name: old.name, birthday: old.birthday };
    assert.equal((await save('PUT', '/4', { children: [snapshot] })).status, 200, 'preserve the unlinked snapshot');
    for (const children of [[old], [extra], [snapshot, extra]]) {
        assert.equal((await save('PUT', '/4', { children })).status, 400, 'never give the snapshot to another child');
    }
});

test('NEW-DOB the children review never confirms a future birthday', async t => {
    const queries = [];
    const request = customersApi(t, {
        release() {},
        async query(sql) { queries.push(String(sql)); return { rows: [], rowCount: 0 }; }
    });
    const res = await request('POST', '/children-review/4/resolve?businessContext=event_genix', {
        sourceChildIds: [2], children: [{ name: 'QA Fixed', birthday: kyivDay(1) }]
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'VALIDATION_BIRTHDAY_FUTURE');
    assert.deepEqual(queries, []);
});

test('NEW-DOB the forms stop a future birthday before sending', async t => {
    const { context, doc, state, notices } = page(t);
    const sent = [];
    Object.assign(context, {
        validateCustomerContacts: () => true,
        saveCustomer: async data => { sent.push(data); return { error: 'stop' }; },
        fetch: async (url, options) => { if (options?.method === 'POST') sent.push(options); return { ok: false, json: async () => ({}) }; }
    });
    const open = birthday => context.openEditModal({
        id: 4, name: 'QA Client', source: 'instagram', tags: [], children: [{ id: 1, name: 'QA Child', birthday }]
    });
    open('2020-02-29');
    assert.equal(doc.getElementById('editChildBirthday0').max, kyivDay(0));
    context.updateCustomerEditingChild(0, 'birthday', kyivDay(1));
    await context.handleSave();
    assert.equal(sent.length, 0);
    assert.match(notices.at(-1)[0], /не може бути в майбутньому/);
    assert.equal(doc.getElementById('editChildBirthday0').getAttribute('aria-invalid'), 'true');

    context.updateCustomerEditingChild(0, 'birthday', kyivDay(0));
    await context.handleSave();
    assert.equal(sent.length, 1, 'today is allowed');

    open('2099-05-01');
    await context.handleSave();
    assert.equal(sent.length, 2, 'an old bad date does not block other edits');
    context.updateCustomerEditingChild(1, 'name', 'New');
    context.updateCustomerEditingChild(1, 'birthday', '2099-05-01');
    context.renderCustomerEditChildren();
    await context.handleSave();
    assert.equal(sent.length, 2, 'REL47-DOB-01 must stop before HTTP');
    assert.equal(doc.getElementById('editChildBirthday1').getAttribute('aria-invalid'), 'true');

    sent.length = 0;
    state.childrenReview = { items: [{ customerId: 4, name: 'QA Client', sourceChildIds: [1], issueCodes: [],
        sources: [{ id: 1, name: 'QA Child', birthday: '2099-05-01', issueCodes: ['birthday_future'] }] }] };
    context.startChildrenReviewEditor(4);
    await context.saveChildrenReviewEditor();
    assert.equal(sent.length, 0);
    assert.match(notices.at(-1)[0], /не може бути в майбутньому/);
});

test('П7-05 resolving one review keeps children confirmed earlier', async t => {
    const updates = [];
    const request = customersApi(t, {
        release() {},
        async query(sql, params) {
            if (/^\s*UPDATE customer_children/i.test(sql)) updates.push({ sql: String(sql), params });
            if (/SELECT \*\s+FROM customers/i.test(sql)) return { rows: [{ id: 4, name: 'QA Client', business_context: 'event_genix' }] };
            if (/AS issue_codes/i.test(sql)) return { rows: [childRow(2, { issue_codes: ['numeric_name'] })] };
            if (/^\s*SELECT[\s\S]*FROM customer_children/i.test(sql)) return { rows: [childRow(1, { source_kind: 'manual_review' }), childRow(2, { name: '7' })] };
            return { rows: [], rowCount: 0 };
        }
    });
    const res = await request('POST', '/children-review/4/resolve?businessContext=event_genix', {
        sourceChildIds: [2], children: [{ name: 'QA Fixed' }]
    });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(updates.map(({ params }) => [Number(params[0]), params[3]]), [[2, 'QA Fixed']]);
});

test('the card shows which child waits for a person', t => {
    const { context } = page(t);
    const html = context.renderCustomerChildrenValue({ children: [
        { id: 1, name: 'QA One', birthday: '2018-01-02', needsReview: true }, { id: 2, name: 'QA Two', birthday: '2018-01-02' }
    ] });
    const cards = new JSDOM(html).window.document.querySelectorAll('.customer-child-card');
    assert.deepEqual([...cards].map(card => card.textContent.includes('Потрібно уточнити')), [true, false]);
});

test('a child with a birthday shows the current age, not the old saved one (П7-11)', t => {
    const { context } = page(t);
    const year = new Date().getFullYear() - 9;
    assert.equal(vm.runInContext(`customerChildAgeDisplay({ birthday: '${year}-01-01', ageSnapshot: 5 })`, context), '9 р.');
    assert.equal(vm.runInContext('customerChildAgeDisplay({ ageSnapshot: 5 })', context), '5 р.');
});

test('a failed phone check says so instead of looking like "no duplicates" (Т7-55)', async t => {
    const { context } = page(t);
    context.fetch = async () => { throw new TypeError('offline'); };
    await vm.runInContext("checkCustomerPhoneDuplicate('0500000001')", context);
    const hint = vm.runInContext("document.getElementById('editPhoneDuplicateHint')", context);
    assert.equal(hint.hidden, false);
    assert.match(hint.textContent, /Не вдалося перевірити/);
});

test('a child that may not be removed returns to the form with all its data', async t => {
    const { context, state, doc, notices } = page(t);
    const children = [
        { id: 1, name: 'QA Child 1', birthday: '2018-01-02', dietaryTags: ['nuts'], dietaryNote: 'QA note' },
        { id: 2, name: 'QA Child 2', birthday: '2019-01-02' }
    ];
    context.openEditModal({ id: 4, name: 'QA Client', source: 'instagram', children, tags: [] });
    context.bindCustomerEditChildrenTools();
    context.updateCustomerEditingChild(1, 'note', 'typed before saving');
    doc.querySelector('[data-child-remove="0"]').click();
    assert.equal(state.editingChildren.length, 1);
    Object.assign(context, {
        validateCustomerContacts: () => true,
        fetch: async () => ({ ok: false, status: 409, json: async () => ({ error: 'QA reason.', code: 'CUSTOMER_CHILD_IN_USE', details: { childId: 1 } }) })
    });
    await context.handleSave();
    const rows = JSON.parse(JSON.stringify(state.editingChildren));
    assert.deepEqual(rows.map(row => [row.id, row.name, row.birthday, row.dietaryTags, row.dietaryNote, row.note]), [
        [1, 'QA Child 1', '2018-01-02', ['nuts'], 'QA note', ''],
        [2, 'QA Child 2', '2019-01-02', [], '', 'typed before saving']
    ]);
    assert.equal(doc.getElementById('editChildName0').value, 'QA Child 1');
    assert.match(notices.at(-1)[0], /QA reason\. .*повернуто/);
});
