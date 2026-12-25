'use strict';

// X-07 (LEAD-STAGE-SYNC) and X-03 (BOOKING-LEAD-LINK): lead stage rules driven
// by booking events, the go-forward sweep, the read-only dry-run plan and the
// booking route wiring.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
    LEAD_BOOKING_STAGE_RULES: RULES,
    checkLeadBookingStageSync,
    dateOnly,
    planLeadStageForBooking,
    syncLeadStagesForBooking
} = require('../services/leadBookingStageSync');
const { transitionLeadStage } = require('../services/leadStageTransition');
const { buildLeadStageSyncPlan, formatLeadStageSyncPlan, parseArgs } = require('../scripts/lead-stage-sync');

const TODAY = '2026-12-16';
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const compact = sql => String(sql).replace(/\s+/g, ' ').trim();

function sliceSource(source, start, end) {
    const first = source.indexOf(start);
    const last = source.indexOf(end, first + start.length);
    assert.ok(first >= 0 && last > first, `missing source block ${start}`);
    return source.slice(first, last);
}

describe('planLeadStageForBooking rules', () => {
    const plan = (leadStage, booking) => planLeadStageForBooking({ leadStage, booking, today: TODAY });

    it('uses only a positive partial balance for the deposit stage, including after refunds', () => {
        for (const status of ['confirmed', 'preliminary']) {
            const booking = { status, date: '2026-12-20', price: 1200 };
            for (const stage of ['new', 'contacted', 'info_sent', 'deal', 'deposit_received']) {
                assert.equal(plan(stage, booking).targetStage, 'waiting');
            }
            assert.equal(plan('waiting', booking), null);
            assert.equal(plan('waiting', { ...booking, collected_minor: 15000 }).targetStage, 'deposit_received');
            assert.equal(plan('deposit_received', { ...booking, collected_minor: 15000 }), null);
            assert.equal(plan('deposit_received', { ...booking, collected_minor: 120000 }).targetStage, 'waiting');
            assert.equal(plan('deposit_received', { ...booking, collected_minor: 0 }).targetStage, 'waiting');
        }
        assert.equal(plan('deal', { status: '', date: TODAY }).targetStage, 'waiting');
        assert.equal(plan('deal', { status: 'preliminary', date: '2026-12-01' }), null);
    });

    it('confirmed booking with a past date moves the lead to completed', () => {
        for (const stage of ['deal', 'deposit_received', 'waiting']) {
            assert.deepEqual(plan(stage, { status: 'confirmed', date: '2026-12-15' }),
                { targetStage: 'completed', rule: RULES.EVENT_PASSED, clearBooking: false }, stage);
        }
        assert.equal(plan('deposit_received', { status: 'confirmed', date: TODAY, price: 1000, collected_minor: 5000 }), null, 'event day is not past yet');
    });

    it('cancelled booking returns a booked lead to deal; pre-booking leads stay', () => {
        assert.deepEqual(plan('deposit_received', { status: 'cancelled', date: '2026-12-20' }),
            { targetStage: 'deal', rule: RULES.BOOKING_CANCELLED, clearBooking: false });
        assert.equal(plan('waiting', { status: 'CANCELLED', date: '2026-12-01' }).targetStage, 'deal');
        assert.equal(plan('deal', { status: 'cancelled', date: '2026-12-20' }), null);
    });

    it('deleted booking row returns a booked lead to deal and clears the dangling link', () => {
        assert.deepEqual(plan('deposit_received', null),
            { targetStage: 'deal', rule: RULES.BOOKING_MISSING, clearBooking: true });
        assert.equal(plan('deal', null), null);
    });

    it('closed stages are never moved', () => {
        for (const stage of ['completed', 'closed', 'lost', 'unknown_stage']) {
            assert.equal(plan(stage, { status: 'cancelled', date: '2026-12-01' }), null, stage);
            assert.equal(plan(stage, { status: 'confirmed', date: '2026-12-01' }), null, stage);
        }
    });

    it('dateOnly accepts varchar dates, ISO timestamps and Date objects', () => {
        assert.equal(dateOnly('2026-12-15'), '2026-12-15');
        assert.equal(dateOnly('2026-12-15T10:00:00Z'), '2026-12-15');
        assert.equal(dateOnly(new Date(2026, 11, 15)), '2026-12-15');
        assert.equal(dateOnly('bad'), '');
    });
});

function stageSyncClient({ leads, booking, leadRows = {} }) {
    const queries = [];
    const client = {
        queries,
        query: async (sql, params = []) => {
            const text = compact(sql);
            queries.push({ text, params });
            if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(text)) return { rows: [], rowCount: null };
            if (/^SELECT id, pipeline_stage FROM leads WHERE booking_id = \$1/.test(text)) {
                return { rows: leads, rowCount: leads.length };
            }
            if (text.includes('FROM lead_interactions i JOIN bookings b')) return { rows: [] };
            if (text.startsWith('SELECT b.id, b.status, b.date, b.price,') && text.includes('FROM bookings b WHERE b.id = $1')) {
                return { rows: booking ? [booking] : [], rowCount: booking ? 1 : 0 };
            }
            if (/^SELECT \* FROM leads WHERE id = \$1/.test(text)) {
                const row = leadRows[params[0]];
                return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
            }
            if (/^SELECT \* FROM bookings WHERE id = \$1/.test(text)) {
                return booking ? { rows: [booking], rowCount: 1 } : { rows: [], rowCount: 0 };
            }
            if (/^UPDATE leads SET pipeline_stage = \$3/.test(text)) {
                const row = leadRows[params[0]];
                const updated = { ...row, pipeline_stage: params[2], status: params[3] };
                if (/booking_id = NULL/.test(text)) updated.booking_id = null;
                leadRows[params[0]] = updated;
                return { rows: [updated], rowCount: 1 };
            }
            if (/^INSERT INTO lead_interactions/.test(text)) return { rows: [], rowCount: 1 };
            throw new Error(`Unexpected query: ${text}`);
        }
    };
    return client;
}

describe('syncLeadStagesForBooking', () => {
    it('cancellation returns the booked lead to deal, logs the rule and adds a history note', async () => {
        const client = stageSyncClient({
            leads: [{ id: 41, pipeline_stage: 'deposit_received' }],
            booking: { id: 'BK-2026-0001', status: 'cancelled', date: '2026-12-20', business_context: 'event_genix' },
            leadRows: { 41: { id: 41, booking_id: 'BK-2026-0001', pipeline_stage: 'deposit_received', status: 'booked' } }
        });
        const result = await syncLeadStagesForBooking(client, {
            bookingId: 'BK-2026-0001', businessContext: 'event_genix', userId: 7, source: 'booking_cancel', today: TODAY
        });
        assert.equal(result.checked, 1);
        assert.deepEqual(result.moved.map(item => [item.leadId, item.fromStage, item.toStage, item.rule]),
            [[41, 'deposit_received', 'deal', RULES.BOOKING_CANCELLED]]);

        const leadSelect = client.queries.find(q => q.text.startsWith('SELECT id, pipeline_stage FROM leads'));
        assert.match(leadSelect.text, /FOR UPDATE$/);
        assert.deepEqual(leadSelect.params[2], ['new', 'contacted', 'info_sent', 'deal', 'deposit_received', 'waiting']);

        const update = client.queries.find(q => q.text.startsWith('UPDATE leads SET pipeline_stage'));
        assert.equal(update.params[2], 'deal');
        assert.equal(update.params[3], 'proposal');
        assert.doesNotMatch(update.text, /booking_id/, 'cancelled booking link is kept for history');

        const logs = client.queries.filter(q => q.text.startsWith('INSERT INTO lead_interactions'));
        assert.equal(logs.length, 2);
        const stageLog = JSON.parse(logs[0].params[3]);
        assert.equal(stageLog.rule, RULES.BOOKING_CANCELLED);
        assert.equal(stageLog.bookingId, 'BK-2026-0001');
        assert.equal(stageLog.source, 'booking_cancel');
        assert.match(logs[1].text, /'note'/);
        assert.equal(logs[1].params[2], 'Бронювання BK-2026-0001 скасовано — лід повернуто в «Угоду».');
        assert.equal(logs[1].params[1], 7);
    });

    it('a deleted booking clears the dangling link without asserting the missing booking', async () => {
        const client = stageSyncClient({
            leads: [{ id: 42, pipeline_stage: 'waiting' }],
            booking: null,
            leadRows: { 42: { id: 42, booking_id: 'BK-2026-0002', pipeline_stage: 'waiting', status: 'booked' } }
        });
        const result = await syncLeadStagesForBooking(client, { bookingId: 'BK-2026-0002', today: TODAY });
        assert.equal(result.moved[0].rule, RULES.BOOKING_MISSING);
        assert.ok(!client.queries.some(q => q.text.startsWith('SELECT * FROM bookings')));
        const update = client.queries.find(q => q.text.startsWith('UPDATE leads SET pipeline_stage'));
        assert.match(update.text, /booking_id = NULL/);
        const note = client.queries.filter(q => q.text.startsWith('INSERT INTO lead_interactions'))[1];
        assert.equal(note.params[2], 'Бронювання BK-2026-0002 видалено — лід повернуто в «Угоду».');
    });

    it('past confirmed booking completes the lead without an extra note', async () => {
        const client = stageSyncClient({
            leads: [{ id: 43, pipeline_stage: 'deposit_received' }],
            booking: { id: 'BK-2026-0003', status: 'confirmed', date: '2026-12-14', business_context: 'event_genix' },
            leadRows: { 43: { id: 43, booking_id: 'BK-2026-0003', pipeline_stage: 'deposit_received', status: 'booked' } }
        });
        const result = await syncLeadStagesForBooking(client, { bookingId: 'BK-2026-0003', today: TODAY });
        assert.equal(result.moved[0].toStage, 'completed');
        assert.equal(client.queries.filter(q => q.text.startsWith('INSERT INTO lead_interactions')).length, 1);
    });

    it('drift guard: a lead that moved meanwhile is not touched', async () => {
        const client = stageSyncClient({
            leads: [{ id: 44, pipeline_stage: 'deposit_received' }],
            booking: { id: 'BK-2026-0004', status: 'cancelled', date: '2026-12-20', business_context: 'event_genix' },
            // The locked row shows another stage than the candidate list.
            leadRows: { 44: { id: 44, booking_id: 'BK-2026-0004', pipeline_stage: 'completed', status: 'completed' } }
        });
        const result = await syncLeadStagesForBooking(client, { bookingId: 'BK-2026-0004', today: TODAY });
        assert.deepEqual(result.moved, []);
        assert.ok(!client.queries.some(q => q.text.startsWith('UPDATE leads')));
    });

    it('does nothing without a booking id or linked open leads', async () => {
        const client = stageSyncClient({ leads: [], booking: null });
        assert.deepEqual(await syncLeadStagesForBooking(client, { bookingId: '' }), { checked: 0, moved: [] });
        assert.deepEqual(await syncLeadStagesForBooking(client, { bookingId: 'BK-1', today: TODAY }), { checked: 0, moved: [] });
        assert.equal(client.queries.length, 1);
    });
});

describe('lead keeps its first live booking (X-07)', () => {
    it('attach with preserveActiveBooking replaces only an empty or cancelled link', async () => {
        const queries = [];
        const client = {
            query: async (sql, params = []) => {
                const text = compact(sql);
                queries.push({ text, params });
                if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(text)) return { rows: [] };
                if (/^SELECT \* FROM leads WHERE id = \$1/.test(text)) {
                    return { rows: [{ id: 5, booking_id: 'BK-OLD', pipeline_stage: 'deal', status: 'proposal' }], rowCount: 1 };
                }
                if (/^SELECT \* FROM bookings WHERE id = \$1/.test(text)) return { rows: [{ id: params[0] }], rowCount: 1 };
                if (/^UPDATE leads SET/.test(text)) return { rows: [{ id: 5, booking_id: 'BK-OLD', pipeline_stage: params[2], status: params[3] }], rowCount: 1 };
                if (/^INSERT INTO lead_interactions/.test(text)) return { rows: [], rowCount: 1 };
                throw new Error(`Unexpected query: ${text}`);
            }
        };
        await transitionLeadStage(client, {
            leadId: 5, businessContext: 'event_genix', targetStage: 'deposit_received', bookingId: 'BK-NEW', preserveActiveBooking: true
        });
        const update = queries.find(q => q.text.startsWith('UPDATE leads SET'));
        assert.match(update.text, /booking_id = CASE WHEN \(leads\.booking_id IS NULL OR EXISTS \( SELECT 1 FROM bookings linked_booking WHERE linked_booking\.id = leads\.booking_id AND LOWER\(COALESCE\(NULLIF\(BTRIM\(linked_booking\.status\), ''\), 'confirmed'\)\) = 'cancelled' \)\) THEN \$5 ELSE leads\.booking_id END/);
        assert.equal(update.params[4], 'BK-NEW');
    });

    it('a stage change writes the history but not the last contact date (EG-L02)', async () => {
        const queries = [];
        const client = {
            async query(sql, params = []) {
                const text = compact(sql);
                queries.push(text);
                if (/^SELECT \* FROM leads WHERE id = \$1/.test(text)) {
                    return { rows: [{ id: 5, pipeline_stage: 'new', status: 'new', last_contact_at: null }], rowCount: 1 };
                }
                if (/^UPDATE leads SET/.test(text)) return { rows: [{ id: 5, pipeline_stage: params[2], status: params[3] }], rowCount: 1 };
                return { rows: [], rowCount: 1 };
            }
        };
        await transitionLeadStage(client, { leadId: 5, businessContext: 'event_genix', targetStage: 'contacted' });
        assert.ok(queries.some(text => text.startsWith('UPDATE leads SET')));
        assert.ok(queries.some(text => text.startsWith('INSERT INTO lead_interactions')));
        assert.equal(queries.some(text => /last_contact_at/.test(text)), false);
    });

    it('leadBookingLink.attach always asks to preserve the live booking', () => {
        const source = read('services/leadBookingLink.js');
        const attach = sliceSource(source, 'async function attachLeadBookingLink(', 'function cleanText(');
        assert.match(attach, /preserveActiveBooking: true/);
    });
});

describe('checkLeadBookingStageSync sweep', () => {
    it('reads only recent bookings and syncs each in its own transaction', async () => {
        const poolQueries = [];
        const clientQueries = [];
        const pool = {
            query: async (sql, params) => {
                poolQueries.push({ text: compact(sql), params });
                return { rows: [{ booking_id: 'BK-2026-0010', business_context: 'event_genix' }] };
            },
            connect: async () => ({
                query: async sql => {
                    const text = compact(sql);
                    clientQueries.push(text);
                    if (text.startsWith('SELECT id, pipeline_stage FROM leads')) return { rows: [] };
                    return { rows: [] };
                },
                release: () => clientQueries.push('RELEASE')
            })
        };
        const log = { info() {}, warn() {} };
        const summary = await checkLeadBookingStageSync({ pool, log, today: TODAY });
        assert.deepEqual(summary, { checkedBookings: 1, moved: 0, failed: 0 });
        const candidate = poolQueries[0];
        assert.match(candidate.text, /b\.date >= \$2 AND b\.date < \$3/);
        assert.match(candidate.text, /b\.updated_at >= NOW\(\) - make_interval\(days => \$4::int\)/);
        assert.deepEqual(candidate.params.slice(1), ['2026-12-13', TODAY, 3, 500]);
        assert.deepEqual(clientQueries, ['BEGIN',
            "SELECT id, pipeline_stage FROM leads WHERE booking_id = $1 AND COALESCE(business_context, 'event_genix') = $2 AND COALESCE(NULLIF(pipeline_stage, ''), 'new') = ANY($3::text[]) AND archived_at IS NULL ORDER BY id FOR UPDATE",
            'COMMIT', 'RELEASE']);
        assert.match(candidate.text, /AND l\.archived_at IS NULL/);
    });

    it('is registered as a guarded hourly scheduler job', () => {
        const { GUARDED_SCHEDULER_JOBS } = require('../config/schedulerSurface');
        const job = GUARDED_SCHEDULER_JOBS.find(item => item.name === 'checkLeadBookingStageSync');
        assert.equal(job?.dedup, 'hourly');
        assert.equal(job?.sourceFile, 'services/leadBookingStageSync.js');
        assert.match(read('server.js'), /guardScheduler\('checkLeadBookingStageSync', checkLeadBookingStageSync, \{ dedup: 'hourly' \}\)/);
    });
});

describe('scripts/lead-stage-sync.js dry-run', () => {
    const rows = [
        { lead_id: 1, pipeline_stage: 'deal', booking_id: 'BK-1', booking_found: true, booking_status: 'confirmed', booking_date: '2026-12-01' },
        { lead_id: 2, pipeline_stage: 'deposit_received', booking_id: 'BK-2', booking_found: true, booking_status: 'cancelled', booking_date: '2026-12-20' },
        { lead_id: 3, price: 1200, collected_minor: 10000, pipeline_stage: 'deposit_received', booking_id: 'BK-3', booking_found: true, booking_status: 'confirmed', booking_date: '2026-12-24' },
        { lead_id: 4, pipeline_stage: 'waiting', booking_id: 'BK-4', booking_found: false, booking_status: null, booking_date: null },
        { lead_id: 5, price: 1200, collected_minor: 10000, pipeline_stage: 'deal', booking_id: 'BK-5', booking_found: true, booking_status: 'confirmed', booking_date: '2026-12-30' }
    ];

    it('plans moves with counts per transition', () => {
        const plan = buildLeadStageSyncPlan(rows, { today: TODAY });
        assert.equal(plan.scanned, 5);
        assert.equal(plan.planned, 4);
        assert.deepEqual(plan.transitions, {
            'deal -> completed': 1,
            'deposit_received -> deal': 1,
            'waiting -> deal': 1,
            'deal -> deposit_received': 1
        });
        assert.deepEqual(plan.items.map(item => item.leadId), [1, 2, 4, 5]);
        assert.equal(plan.businessContext, 'event_genix');
    });

    it('prints only ids, stages and counts', () => {
        const text = formatLeadStageSyncPlan(buildLeadStageSyncPlan(rows, { today: TODAY }));
        assert.match(text, /read-only/);
        assert.match(text, /lead=1 booking=BK-1 deal -> completed rule=event_passed/);
        assert.match(text, /deposit_received -> deal: 1/);
        assert.doesNotMatch(text, /client_name|phone|\+380/i);
    });

    it('is read-only by default and apply needs an explicit plan file', () => {
        assert.equal(parseArgs(['node', 'x']).apply, false);
        assert.equal(parseArgs(['node', 'x']).business, 'event_genix');
        const source = read('scripts/lead-stage-sync.js');
        assert.match(source, /--apply needs --plan <file>/);
        const dryRun = sliceSource(source, 'async function readLeadBookingRows(', 'async function applyLeadStageSyncPlan(');
        assert.doesNotMatch(dryRun, /UPDATE|INSERT|DELETE/);
        assert.doesNotMatch(dryRun, /client_name|phone/);
    });
});

describe('booking routes wire the lead rules (X-03, X-07)', () => {
    const bookings = read('routes/bookings.js');

    function handoffContext({ automatic }) {
        const calls = [];
        const context = {
            log: { warn() {}, error() {} },
            sideEffectsAllowedForContext: () => true,
            bookingLeadAutoCreateAllowedForContext: () => automatic,
            hasBookingLeadIdentity: () => true,
            attachLeadBookingLink: async () => { calls.push('attach'); return { attached: true }; },
            ensureLeadForBooking: async () => { calls.push('ensure'); return { attached: true, leadId: 900 }; }
        };
        vm.createContext(context);
        vm.runInContext(sliceSource(bookings, 'async function runOptionalBookingTransactionStep(', 'async function queueBookingEventInTransaction('), context);
        vm.runInContext(sliceSource(bookings, 'async function syncBookingLeadHandoff(', '// Resolve animator line name'), context);
        return { context, calls, client: { query: async () => ({ rows: [] }) } };
    }

    it('Event Genix booking creates/links a lead only when the drawer asked for it', async () => {
        const plain = handoffContext({ automatic: false });
        assert.equal(await plain.context.syncBookingLeadHandoff(plain.client, { id: 'BK-1' }, 10, 'event_genix'), null);
        assert.deepEqual(plain.calls, []);

        const requested = handoffContext({ automatic: false });
        const booking = { id: 'BK-2', leadAction: 'create' };
        const result = await requested.context.syncBookingLeadHandoff(requested.client, booking, 10, 'event_genix');
        assert.equal(result.leadId, 900);
        assert.equal(booking.leadId, 900);
        assert.deepEqual(requested.calls, ['ensure']);

        const linked = handoffContext({ automatic: false });
        await linked.context.syncBookingLeadHandoff(linked.client, { id: 'BK-3', leadId: 55 }, 10, 'event_genix');
        assert.deepEqual(linked.calls, ['attach']);
    });

    it('stage sync never blocks the booking change and runs behind its own savepoint', async () => {
        const calls = [];
        const context = {
            log: { warn: message => calls.push(`warn:${message}`) },
            sideEffectsAllowedForContext: () => true,
            actorUserId: user => user?.id || null,
            syncLeadStagesForBooking: async () => { throw Object.assign(new Error('x'), { code: 'lead_reference_unavailable' }); }
        };
        vm.createContext(context);
        vm.runInContext(sliceSource(bookings, 'async function syncBookingLeadStagesAfterChange(', '// Resolve animator line name'), context);
        const client = { query: async sql => { calls.push(sql); return { rows: [] }; } };
        assert.equal(await context.syncBookingLeadStagesAfterChange(client, 'BK-1', 'event_genix', { id: 3 }, 'booking_cancel'), null);
        assert.deepEqual(calls.slice(0, 3), ['SAVEPOINT booking_lead_stage_sync',
            'ROLLBACK TO SAVEPOINT booking_lead_stage_sync', 'RELEASE SAVEPOINT booking_lead_stage_sync']);
        assert.match(calls[3], /lead_reference_unavailable/);
    });

    it('cancel, permanent delete, confirm and status/date edits re-check the linked lead', () => {
        const remove = sliceSource(bookings, "router.delete('/:id', requireAction('delete_booking')", "router.post('/:id/linked-atomic'");
        assert.match(remove, /syncBookingLeadStagesAfterChange\(client, id, businessContext, req\.user,\s*permanent \? 'booking_permanent_delete' : 'booking_cancel'\);\s*\}\s*await client\.query\('COMMIT'\)/);
        const confirm = sliceSource(bookings, "router.post('/:id/confirm'", "router.post('/:id/preliminary'");
        assert.match(confirm, /syncBookingLeadStagesAfterChange\(client, confirmedRow\.id, businessContext, actor, 'booking_confirm'\);\s*\}\s*await client\.query\('COMMIT'\)/);
        const update = sliceSource(bookings, "router.put('/:id', requireAction('edit_booking')", "router.patch('/:id/payment'");
        assert.match(update, /oldBooking\.status !== newStatus \|\| String\(oldBooking\.date \|\| ''\) !== String\(b\.date \|\| ''\)/);
        assert.match(update, /syncBookingLeadStagesAfterChange\(client, id, businessContext, req\.user, 'booking_update'\);\s*\}\s*await commitBookingTransaction/);
    });

    it('customer detail lead context carries the stage and booking for the drawer', () => {
        const customers = read('routes/customers.js');
        const mapper = sliceSource(customers, 'function mapCompactBookingLeadContext(', 'function resolveCustomerBookingLeadContext(');
        assert.match(mapper, /pipelineStage: row\.pipeline_stage \|\| null/);
        assert.match(mapper, /bookingId: row\.booking_id \|\| null/);
        assert.match(customers, /COALESCE\(NULLIF\(l\.pipeline_stage, ''\), 'new'\) AS pipeline_stage,\s*l\.booking_id/);
    });

    it('drawer "create" for an existing customer names the lead after the customer card', async () => {
        const { ensureLeadForBooking } = require('../services/leadBookingLink');
        const queries = [];
        const client = {
            query: async (sql, params = []) => {
                const text = compact(sql);
                queries.push({ text, params });
                if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(text)) return { rows: [] };
                if (/^SELECT name, phone, instagram FROM customers WHERE id = \$1/.test(text)) {
                    return { rows: [{ name: 'Картка Тест', phone: '+380990000001', instagram: null }], rowCount: 1 };
                }
                if (/^SELECT \* FROM (bookings|customers|leads) WHERE id = \$1/.test(text)) {
                    return { rows: [{ id: params[0], business_context: 'event_genix' }], rowCount: 1 };
                }
                if (/^SELECT id FROM leads WHERE/.test(text)) return { rows: [], rowCount: 0 };
                if (/^INSERT INTO leads/.test(text)) return { rows: [{ id: 321 }], rowCount: 1 };
                if (/^UPDATE customers SET lead_id/.test(text)) return { rows: [], rowCount: 1 };
                if (/^WITH scoped_parents AS/.test(text)) return { rows: [], rowCount: 1 };
                throw new Error(`Unexpected query: ${text}`);
            }
        };
        const result = await ensureLeadForBooking(client, {
            booking: { id: 'BK-2026-0100', status: 'confirmed', date: '2026-12-20', time: '12:00', label: 'Програма', leadAction: 'create' },
            customerId: 701,
            businessContext: 'event_genix'
        });
        assert.equal(result.attached, true);
        assert.equal(result.created, true);
        const lookup = queries.find(q => q.text.startsWith('SELECT id FROM leads WHERE'));
        assert.equal(lookup.params[8], 701);
        assert.equal(lookup.params[2], '+380990000001');
        const insert = queries.find(q => q.text.startsWith('INSERT INTO leads'));
        assert.equal(insert.params[1], 'Картка Тест');
        assert.equal(insert.params[14], 'waiting');
    });

    it('ensureLeadForBooking reuses the customer’s open lead through lead_customer_links', () => {
        const source = read('services/leadBookingLink.js');
        const ensure = sliceSource(source, 'async function ensureLeadForBooking(', 'module.exports');
        assert.match(ensure, /FROM lead_customer_links lcl\s+WHERE lcl\.lead_id = leads\.id\s+AND lcl\.customer_id = \$9::int/);
        assert.match(ensure, /positiveRecordId\(customerId\) \|\| null\]/);
        assert.match(source, /async function bookingWithCustomerContacts\(/);
    });
});

describe('archived leads stay out of booking automation (X-11 + X-03/X-07)', () => {
    it('stage sync skips a lead archived after it was listed', async () => {
        const client = stageSyncClient({
            leads: [{ id: 51, pipeline_stage: 'deposit_received' }],
            booking: { id: 'BK-2026-0051', status: 'cancelled', date: '2026-12-20', business_context: 'event_genix' },
            leadRows: { 51: { id: 51, booking_id: 'BK-2026-0051', pipeline_stage: 'deposit_received', status: 'booked', archived_at: '2026-12-15T10:00:00Z' } }
        });
        const result = await syncLeadStagesForBooking(client, { bookingId: 'BK-2026-0051', today: TODAY });
        assert.deepEqual(result.moved, []);
        const leadSelect = client.queries.find(q => q.text.startsWith('SELECT id, pipeline_stage FROM leads'));
        assert.match(leadSelect.text, /AND archived_at IS NULL/);
        assert.ok(!client.queries.some(q => q.text.startsWith('UPDATE leads')));
        assert.ok(!client.queries.some(q => q.text.startsWith('INSERT INTO lead_interactions')));
    });

    it('attach refuses an archived lead without changing it', async () => {
        const { attachLeadBookingLink } = require('../services/leadBookingLink');
        const queries = [];
        const client = {
            query: async (sql, params = []) => {
                const text = compact(sql);
                queries.push({ text, params });
                if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(text)) return { rows: [] };
                if (/^SELECT \* FROM leads WHERE id = \$1/.test(text)) {
                    return { rows: [{ id: 61, booking_id: null, pipeline_stage: 'deal', status: 'proposal', archived_at: '2026-12-15T10:00:00Z' }], rowCount: 1 };
                }
                throw new Error(`Unexpected query: ${text}`);
            }
        };
        const result = await attachLeadBookingLink(client, {
            leadId: 61, bookingId: 'BK-2026-0061', customerId: 9, businessContext: 'event_genix', bookingStatus: 'confirmed'
        });
        assert.deepEqual(result, { attached: false, reason: 'lead_archived', leadId: 61 });
        assert.ok(!queries.some(q => /^(UPDATE|INSERT)/.test(q.text)));
    });

    it('the booking route stops an explicit handoff when the lead is archived', () => {
        const source = read('routes/bookings.js');
        const handoff = sliceSource(source, 'async function syncBookingLeadHandoff(', 'async function syncBookingLeadStagesAfterChange(');
        assert.match(handoff, /attached\.reason === 'lead_archived'[\s\S]*?leadWriteConflict\('lead_archived'/);
    });

    it('ensureLeadForBooking, the drawer lead context and the dry-run script skip archived leads', () => {
        const link = read('services/leadBookingLink.js');
        const ensure = sliceSource(link, 'async function ensureLeadForBooking(', 'module.exports');
        assert.match(ensure, /SELECT id\s+FROM leads\s+WHERE COALESCE\(business_context, '\$\{DEFAULT_BUSINESS_CONTEXT\}'\) = \$1\s+AND archived_at IS NULL/);
        const customers = read('routes/customers.js');
        assert.match(customers, /FROM durable_lead_ids dli[\s\S]*?AND l\.archived_at IS NULL\s+ORDER BY l\.updated_at DESC NULLS LAST, l\.id DESC\s+LIMIT 2/);
        const script = read('scripts/lead-stage-sync.js');
        // booking_id rule: dry-run + apply; customer-link rule: dry-run + apply.
        assert.equal((script.match(/AND l\.archived_at IS NULL/g) || []).length, 4);
        assert.match(script, /AND c\.archived_at IS NULL/);
    });
});
