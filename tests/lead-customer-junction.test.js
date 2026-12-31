'use strict';

// X-17 / X-05: one consolidated test of the lead ↔ customer junction.
// lead_customer_links is the source of truth; customers.lead_id is written in
// the same transaction as the link row on every path that links them
// (conversion to a deal, operator link, booking customer sync), and the
// customer list reads the latest lead from the link table. Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const leadsRoute = fs.readFileSync(path.join(root, 'routes/leads.js'), 'utf8');
const customersRoute = fs.readFileSync(path.join(root, 'routes/customers.js'), 'utf8');

function block(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `${start} .. ${end}`);
    return source.slice(from, to);
}

// Minimal in-memory database that understands the junction queries.
function fakeDatabase(seed) {
    let state = structuredClone(seed);
    let nextLinkId = 1;
    const ctx = row => row.business_context || 'event_genix';
    const queryable = {
        failOn: null,
        async query(sql, params = []) {
            if (queryable.failOn && sql.includes(queryable.failOn)) throw new Error('synthetic failure');
            if (/SELECT customer_id FROM bookings/.test(sql)) {
                const booking = state.bookings.find(b => String(b.id) === String(params[0]) && ctx(b) === params[1]);
                return { rows: booking ? [{ customer_id: booking.customer_id }] : [] };
            }
            if (/INSERT INTO lead_customer_links/.test(sql)) {
                const [business, leadId, customerId, linkType, source, metadata] = params;
                const lead = state.leads.find(l => l.id === leadId && ctx(l) === business);
                const customer = state.customers.find(c => c.id === customerId && ctx(c) === business);
                if (!lead || !customer) return { rows: [] };
                let link = state.links.find(l => l.business_context === business && l.lead_id === leadId
                    && l.customer_id === customerId && l.link_type === linkType);
                if (!link) {
                    link = { id: nextLinkId++, business_context: business, lead_id: leadId, customer_id: customerId, link_type: linkType };
                    state.links.push(link);
                }
                Object.assign(link, { source, metadata: JSON.parse(metadata), seq: nextLinkId++ });
                return { rows: [{ ...link }] };
            }
            if (/UPDATE customers\s+SET lead_id = COALESCE\(lead_id, \$2\)/.test(sql)) {
                const [source, leadId, note, customerId, business] = params;
                const customer = state.customers.find(c => c.id === customerId && ctx(c) === business);
                if (!customer) return { rows: [] };
                const hadSource = Boolean(customer.source);
                customer.lead_id = customer.lead_id ?? leadId;
                if (!hadSource) {
                    customer.notes = [customer.notes, note].filter(Boolean).join('\n');
                    customer.source = source;
                }
                return { rows: [{ ...customer }] };
            }
            if (/WITH candidates AS/.test(sql)) {
                const [leadId, business] = params;
                return { rows: state.customers.filter(c => ctx(c) === business && !c.archived_at &&
                    (c.lead_id === leadId || state.links.some(l => l.lead_id === leadId &&
                        l.business_context === business && l.customer_id === c.id))).map(c => ({ id: c.id, linked: true })) };
            }
            if (/SELECT \* FROM customers WHERE id/.test(sql)) {
                return { rows: state.customers.filter(c => c.id === params[0] && ctx(c) === params[1] && !c.archived_at) };
            }
            throw new Error('Unexpected query: ' + sql.slice(0, 80));
        }
    };
    // Same contract as withLeadPatchGuardedTransaction: all or nothing.
    async function transaction(callback) {
        const snapshot = structuredClone(state);
        const savedId = nextLinkId;
        try {
            return await callback(queryable);
        } catch (err) {
            state = snapshot;
            nextLinkId = savedId;
            throw err;
        }
    }
    return { queryable, transaction, state: () => state };
}

function loadJunction() {
    const logs = [];
    const context = vm.createContext({
        leadCustomerChoices: require('../services/leadBookingWrite').leadCustomerChoices,
        DEFAULT_BUSINESS_CONTEXT: 'event_genix',
        normalizeBusinessContext: value => String(value || '').trim() || null,
        normalizeCustomerSource: value => String(value || 'unknown'),
        getCustomerSourceLabel: value => `label:${value}`,
        syncLeadCelebrantsToCustomerChildren: async (_q, _lead, customer) => ({ customer, children: [] }),
        log: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
        JSON, Number, String, parseInt
    });
    vm.runInContext(block(leadsRoute, 'async function linkLeadCustomer(', 'function customerMatchesBusinessContext(')
        + block(leadsRoute, 'function customerMatchesBusinessContext(', 'async function ensureDealCustomerForLead('), context);
    return { context, logs };
}

const seed = () => ({
    leads: [
        { id: 10, business_context: 'event_genix', booking_id: 500, source: 'instagram' },
        { id: 11, business_context: 'event_genix', booking_id: 501, source: 'telegram' },
        { id: 12, business_context: 'dar', booking_id: 502, source: 'instagram' }
    ],
    customers: [
        { id: 1, business_context: 'event_genix', lead_id: null, source: '', notes: '' },
        { id: 2, business_context: 'event_genix', lead_id: 99, source: 'google', notes: 'kept' },
        { id: 3, business_context: 'event_genix', lead_id: null, source: '', notes: '' }
    ],
    bookings: [
        { id: 500, business_context: 'event_genix', customer_id: 1 },
        { id: 501, business_context: 'event_genix', customer_id: 2 },
        { id: 502, business_context: 'dar', customer_id: 3 }
    ],
    links: []
});

test('booking customer sync writes the link row and customers.lead_id together', async () => {
    const { context, logs } = loadJunction();
    const db = fakeDatabase(seed());
    const lead = db.state().leads[0];
    const result = await db.transaction(q => context.syncLeadBookingCustomer(q, lead, 'event_genix', { userId: 7 }));
    assert.equal(result.mode, 'booking_customer');
    const state = db.state();
    assert.deepEqual(state.links.map(l => [l.lead_id, l.customer_id, l.link_type]), [[10, 1, 'booking_customer']]);
    assert.equal(state.customers[0].lead_id, 10);
    assert.equal(state.customers[0].source, 'instagram');
    // The durable reader resolves the same customer through the link table.
    const linked = await context.findDurablyLinkedCustomerForLead(db.queryable, lead, 'event_genix');
    assert.equal(linked.id, 1);
    // X-13: the log carries ids only.
    assert.ok(logs.every(entry => !JSON.stringify(entry).includes('instagram')));
});

test('an existing customers.lead_id and source are kept; the link is still recorded', async () => {
    const { context } = loadJunction();
    const db = fakeDatabase(seed());
    await db.transaction(q => context.syncLeadBookingCustomer(q, db.state().leads[1], 'event_genix'));
    const state = db.state();
    assert.equal(state.customers[1].lead_id, 99, 'first lead wins, no rewrite');
    assert.equal(state.customers[1].source, 'google');
    assert.equal(state.customers[1].notes, 'kept');
    assert.deepEqual(state.links.map(l => [l.lead_id, l.customer_id]), [[11, 2]]);
});

test('a failure after the link insert rolls both writes back', async () => {
    const { context } = loadJunction();
    const db = fakeDatabase(seed());
    db.queryable.failOn = 'UPDATE customers';
    await assert.rejects(db.transaction(q => context.syncLeadBookingCustomer(q, db.state().leads[0], 'event_genix')));
    const state = db.state();
    assert.equal(state.links.length, 0, 'no orphan link row');
    assert.equal(state.customers[0].lead_id, null, 'no half-written customer');
});

test('cross-business booking customers are not linked', async () => {
    const { context } = loadJunction();
    const db = fakeDatabase(seed());
    const lead = { ...db.state().leads[2], business_context: 'event_genix', booking_id: 502 };
    const result = await db.transaction(q => context.syncLeadBookingCustomer(q, lead, 'event_genix'));
    assert.equal(result, null);
    assert.equal(db.state().links.length, 0);
    assert.equal(db.state().customers[2].lead_id, null);
});

test('leads without a booking or with an invalid id do nothing', async () => {
    const { context } = loadJunction();
    const db = fakeDatabase(seed());
    assert.equal(await context.syncLeadBookingCustomer(db.queryable, { id: 10 }, 'event_genix'), null);
    assert.equal(await context.syncLeadBookingCustomer(db.queryable, { id: 'x', booking_id: 500 }, 'event_genix'), null);
    assert.equal(db.state().links.length, 0);
});

test('every linking path writes link and lead_id through one transaction client', () => {
    // Booking customer sync: awaited in a guarded transaction, never fire-and-forget.
    assert.ok(!/setImmediate\(async \(\) => \{[\s\S]{0,600}linkLeadCustomer\(pool/.test(leadsRoute), 'no fire-and-forget link writes');
    const syncCalls = leadsRoute.match(/runPostCommitLeadStep\('booking customer sync', client => syncLeadBookingCustomer\(client,/g) || [];
    assert.equal(syncCalls.length, 2, 'PATCH /:id and PATCH /:id/stage');
    // Conversion to a deal: lead_id update and link share the queryable.
    const ensure = block(leadsRoute, 'async function ensureDealCustomerForLead(', '\nrouter.');
    assert.match(ensure, /lead_id = CASE WHEN lead_id IS NULL OR lead_id = \$7 THEN \$7 ELSE lead_id END/);
    assert.match(ensure, /linkLeadCustomer\(queryable,/);
    // Operator link: lead_id update and link inside BEGIN … COMMIT on one client.
    const operator = block(leadsRoute, "router.post('/:id/link-customer'", "\nrouter.");
    assert.match(operator, /client\.query\('BEGIN'\)/);
    assert.match(operator, /SET lead_id = CASE WHEN lead_id IS NULL OR lead_id = \$1 THEN \$1 ELSE lead_id END/);
    assert.match(operator, /linkLeadCustomer\(client,/);
    assert.match(operator, /client\.query\('COMMIT'\)/);
});

test('customer list and card read leads from lead_customer_links (X-04/X-05)', () => {
    assert.match(customersRoute, /leadPipelineStage: row\.pipeline_stage/);
    assert.match(customersRoute, /FROM lead_customer_links/);
});

test('booking sync skips a different customer after the deal card has been resolved', async () => {
    const { context } = loadJunction();
    const db = fakeDatabase(seed());
    const before = structuredClone(db.state());
    const result = await db.transaction(q => context.syncLeadBookingCustomer(q, db.state().leads[0],
        'event_genix', { expectedCustomerId: 2 }));
    assert.equal(result, null);
    assert.deepEqual(db.state(), before);
});

test('two leads share one customer through history even after booking references are removed', async () => {
    const { context } = loadJunction();
    const data = seed();
    data.bookings[1].customer_id = 1;
    const db = fakeDatabase(data);
    for (const lead of data.leads.slice(0, 2)) {
        await db.transaction(q => context.syncLeadBookingCustomer(q, lead, 'event_genix', { userId: 7 }));
    }
    const second = { ...data.leads[1], booking_id: null };
    const read = () => context.findDurablyLinkedCustomerForLead(db.queryable, second, 'event_genix');
    assert.equal(db.state().customers[0].lead_id, 10);
    assert.deepEqual(db.state().links.map(row => [row.lead_id, row.customer_id]), [[10, 1], [11, 1]]);
    assert.equal((await read()).id, 1);
    await context.linkLeadCustomer(db.queryable, { leadId: 11, customerId: 2, linkType: 'operator_link' });
    const snapshot = structuredClone(db.state());
    assert.equal(await read(), null);
    const result = await context.resolveDealCard(db.queryable, second, 'event_genix');
    assert.equal(result.mode, 'choice_required');
    assert.deepEqual(result.choices.map(row => row.id), [1, 2]);
    assert.deepEqual(db.state(), snapshot);
});
