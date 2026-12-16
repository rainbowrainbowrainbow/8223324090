'use strict';

// X-07 part b (LEAD-STAGE-SYNC): opt-in customer-link rule of
// scripts/lead-stage-sync.js for open leads without booking_id.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    CUSTOMER_RULES,
    applyCustomerStageSyncItems,
    buildCustomerStageSyncPlan,
    buildLeadStageSyncPlan,
    formatLeadStageSyncPlan,
    parseArgs,
    planLeadStageForCustomerBookings,
    readCustomerBookingRows
} = require('../scripts/lead-stage-sync');

const TODAY = '2026-12-16';
const compact = sql => String(sql).replace(/\s+/g, ' ').trim();
const plan = (leadStage, bookings) => planLeadStageForCustomerBookings({ leadStage, bookings, today: TODAY });

describe('customer-link rule (pure)', () => {
    it('only past confirmed bookings move an open lead to completed', () => {
        const result = plan('deal', [{ id: 'BK-1', status: 'confirmed', date: '2026-07-01' }, { id: 'BK-2', status: 'cancelled', date: '2026-12-30' }]);
        assert.deepEqual(result, { targetStage: 'completed', rule: CUSTOMER_RULES.CUSTOMER_EVENT_PASSED, bookingIds: ['BK-1'] });
        assert.equal(plan('deposit_received', [{ id: 'BK-1', status: 'confirmed', date: '2026-07-01' }]).targetStage, 'completed');
        assert.equal(plan('contacted', [{ id: 'BK-1', status: 'confirmed', date: '2026-07-01' }]).targetStage, 'completed');
    });

    it('any future confirmed booking gives deposit_received, even with past ones', () => {
        const result = plan('deal', [
            { id: 'BK-1', status: 'confirmed', date: '2026-07-01' },
            { id: 'BK-3', status: 'confirmed', date: '2026-12-16' },
            { id: 'BK-2', status: 'preliminary', date: '2027-01-10' }
        ]);
        assert.deepEqual(result, { targetStage: 'deposit_received', rule: CUSTOMER_RULES.CUSTOMER_BOOKING_CONFIRMED, bookingIds: ['BK-3'] });
        assert.equal(plan('waiting', [{ id: 'BK-3', status: 'confirmed', date: '2027-01-01' }]).targetStage, 'deposit_received');
        assert.equal(plan('deposit_received', [{ id: 'BK-3', status: 'confirmed', date: '2027-01-01' }]).targetStage, null);
    });

    it('only preliminary future bookings give waiting', () => {
        assert.deepEqual(plan('deal', [{ id: 'BK-4', status: 'preliminary', date: '2027-02-01' }]),
            { targetStage: 'waiting', rule: CUSTOMER_RULES.CUSTOMER_BOOKING_PRELIMINARY, bookingIds: ['BK-4'] });
        assert.equal(plan('deposit_received', [{ id: 'BK-4', status: 'preliminary', date: '2027-02-01' }]).targetStage, null);
    });

    it('only cancelled bookings, past preliminary or closed stages change nothing', () => {
        assert.deepEqual(plan('deal', [{ id: 'BK-5', status: 'cancelled', date: '2026-07-01' }]), { targetStage: null, reason: 'only_cancelled' });
        assert.deepEqual(plan('deal', [{ id: 'BK-6', status: 'preliminary', date: '2026-07-01' }]), { targetStage: null, reason: 'only_unconfirmed_past' });
        for (const stage of ['completed', 'closed', 'lost']) {
            assert.equal(plan(stage, [{ id: 'BK-1', status: 'confirmed', date: '2026-07-01' }]).targetStage, null, stage);
        }
    });
});

describe('customer-link rule dry-run', () => {
    const rows = [
        { lead_id: 71, pipeline_stage: 'deal', customer_id: 5, booking_id: 'BK-1', booking_status: 'confirmed', booking_date: '2026-06-01' },
        { lead_id: 71, pipeline_stage: 'deal', customer_id: 6, booking_id: 'BK-2', booking_status: 'confirmed', booking_date: '2026-07-01' },
        { lead_id: 45, pipeline_stage: 'deposit_received', customer_id: 7, booking_id: 'BK-3', booking_status: 'confirmed', booking_date: '2026-08-01' },
        { lead_id: 161, pipeline_stage: 'deal', customer_id: 8, booking_id: 'BK-4', booking_status: 'confirmed', booking_date: '2027-01-05' },
        { lead_id: 162, pipeline_stage: 'deal', customer_id: 9, booking_id: 'BK-5', booking_status: 'preliminary', booking_date: '2027-01-05' },
        { lead_id: 163, pipeline_stage: 'deal', customer_id: 10, booking_id: 'BK-6', booking_status: 'cancelled', booking_date: '2026-05-05' }
    ];

    it('plans per-rule counts and ids, separate from the booking_id rule', () => {
        const customer = buildCustomerStageSyncPlan(rows, { today: TODAY });
        assert.equal(customer.summary.scanned, 5);
        assert.equal(customer.summary.planned, 4);
        assert.deepEqual(customer.summary.rules, {
            customer_event_passed: 2,
            customer_booking_confirmed: 1,
            customer_booking_preliminary: 1
        });
        assert.deepEqual(customer.summary.unchanged, { only_cancelled: 1 });
        assert.deepEqual(customer.items.map(item => item.leadId), [45, 71, 161, 162]);
        assert.deepEqual(customer.items.find(item => item.leadId === 71).customerIds, [5, 6]);

        const full = buildLeadStageSyncPlan([], { today: TODAY });
        full.includeCustomerBookings = true;
        full.customer = customer.summary;
        full.customerItems = customer.items;
        const text = formatLeadStageSyncPlan(full);
        assert.match(text, /Customer-link rule \(--include-customer-bookings\)/);
        assert.match(text, /rule customer_event_passed: 2/);
        assert.match(text, /lead=71 customers=5\+6 bookings=BK-1,BK-2 deal -> completed rule=customer_event_passed/);
        assert.doesNotMatch(text, /phone|client_name|\+380/i);
        assert.doesNotMatch(formatLeadStageSyncPlan(buildLeadStageSyncPlan([], { today: TODAY })), /Customer-link/);
    });

    it('is opt-in and reads links through lead_customer_links and customers.lead_id', async () => {
        assert.equal(parseArgs(['node', 'x']).includeCustomerBookings, false);
        assert.equal(parseArgs(['node', 'x', '--include-customer-bookings']).includeCustomerBookings, true);
        const queries = [];
        await readCustomerBookingRows({ async query(sql, params) { queries.push({ sql: compact(sql), params }); return { rows: [] }; } }, { businessContext: 'event_genix' });
        const sql = queries[0].sql;
        assert.match(sql, /NULLIF\(l\.booking_id, ''\) IS NULL/);
        assert.match(sql, /AND l\.archived_at IS NULL/);
        assert.match(sql, /JOIN lead_customer_links lcl/);
        assert.match(sql, /JOIN customers c ON c\.lead_id = ol\.id/);
        assert.match(sql, /AND c\.archived_at IS NULL/);
        assert.match(sql, /AND b\.linked_to IS NULL/);
        assert.doesNotMatch(sql, /UPDATE|INSERT|DELETE|phone|name/i);
        assert.deepEqual(queries[0].params[0], 'event_genix');
    });
});

describe('customer-link rule apply (mocked pool)', () => {
    function mockPool({ lead, bookingRows }) {
        const queries = [];
        const client = {
            async query(sql, params) {
                const text = compact(sql);
                queries.push({ text, params });
                if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] };
                if (text.startsWith('SELECT l.id, COALESCE')) return { rows: lead ? [lead] : [] };
                if (text.startsWith('WITH open_leads')) return { rows: bookingRows };
                // transitionLeadStage: read with lock, update, history.
                if (/FROM leads/.test(text) && /FOR UPDATE/.test(text)) {
                    return { rows: [{ id: lead.id, pipeline_stage: lead.pipeline_stage, status: 'proposal', business_context: 'event_genix', booking_id: null, archived_at: null }] };
                }
                if (/^UPDATE leads/.test(text)) return { rows: [{ id: lead.id, pipeline_stage: params?.find(value => value === 'completed') || 'completed', status: 'completed' }], rowCount: 1 };
                return { rows: [], rowCount: 1 };
            },
            release() {}
        };
        return { queries, pool: { async connect() { return client; } } };
    }

    const item = { leadId: 71, fromStage: 'deal', toStage: 'completed', rule: 'customer_event_passed', customerIds: [5], bookingIds: ['BK-1'] };
    const pastRows = [{ lead_id: 71, pipeline_stage: 'deal', customer_id: 5, booking_id: 'BK-1', booking_status: 'confirmed', booking_date: '2026-06-01' }];

    it('skips a lead whose stage drifted or whose bookings now give another target', async () => {
        const drifted = mockPool({ lead: { id: 71, pipeline_stage: 'deposit_received' }, bookingRows: pastRows });
        let summary = await applyCustomerStageSyncItems(drifted.pool, { businessContext: 'event_genix', customerItems: [item] }, { today: TODAY });
        assert.deepEqual(summary.skippedLeadIds, [71]);
        assert.ok(!drifted.queries.some(query => /^UPDATE|^INSERT/.test(query.text)));

        const rebooked = mockPool({ lead: { id: 71, pipeline_stage: 'deal' }, bookingRows: [
            ...pastRows,
            { lead_id: 71, pipeline_stage: 'deal', customer_id: 5, booking_id: 'BK-9', booking_status: 'confirmed', booking_date: '2027-03-01' }
        ] });
        summary = await applyCustomerStageSyncItems(rebooked.pool, { businessContext: 'event_genix', customerItems: [item] }, { today: TODAY });
        assert.deepEqual(summary.skippedLeadIds, [71]);
        assert.ok(!rebooked.queries.some(query => /^UPDATE|^INSERT/.test(query.text)));

        const gone = mockPool({ lead: null, bookingRows: pastRows });
        summary = await applyCustomerStageSyncItems(gone.pool, { businessContext: 'event_genix', customerItems: [item] }, { today: TODAY });
        assert.deepEqual(summary.skippedLeadIds, [71]);
    });

    it('re-reads the lead with a lock and a booking_id / archive guard', async () => {
        const { pool, queries } = mockPool({ lead: { id: 71, pipeline_stage: 'deal' }, bookingRows: pastRows });
        await applyCustomerStageSyncItems(pool, { businessContext: 'event_genix', customerItems: [item] }, { today: TODAY }).catch(() => {});
        const lock = queries.find(query => query.text.startsWith('SELECT l.id, COALESCE'));
        assert.match(lock.text, /NULLIF\(l\.booking_id, ''\) IS NULL AND l\.archived_at IS NULL FOR UPDATE OF l/);
        assert.deepEqual(lock.params, [71, 'event_genix']);
        const reread = queries.find(query => query.text.startsWith('WITH open_leads'));
        assert.deepEqual(reread.params.slice(-1), [71]);
    });

    it('writes the history note in the same transaction as the move', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'lead-stage-sync.js'), 'utf8');
        const apply = source.slice(source.indexOf('async function applyCustomerStageSyncItems('), source.indexOf('async function main('));
        assert.match(apply, /applyLeadStagePlan\(client,/);
        assert.match(apply, /INSERT INTO lead_interactions/);
        assert.ok(apply.indexOf('INSERT INTO lead_interactions') < apply.indexOf("client.query('COMMIT')"));
        assert.match(apply, /source: 'scripts\/lead-stage-sync'/);
    });
});
