const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    attachAccountantTask,
    BanquetDepositError,
    confirmDeposit,
    createOrLoadDepositHandoff,
    getDepositProjectionById,
    getDepositProjectionForBooking,
    syncDepositEventDate,
    verifyDepositAccounting,
    listDepositsForAccounting
} = require('../services/banquetDeposits');
const { depositMoneyState } = require('../services/depositMoneyState');
const { collectedMinorSql } = require('../services/leadBookingPayment');

const ROOT = path.resolve(__dirname, '..');

function fakeDb(handler) {
    const queries = [];
    const client = {
        async query(text, params = []) {
            queries.push({ text, params });
            if (/^(BEGIN|COMMIT|ROLLBACK)$/i.test(String(text).trim())) {
                return { rows: [], rowCount: 0 };
            }
            return handler(String(text), params, queries);
        },
        release() {}
    };
    return {
        queries,
        db: client,
        pool: {
            connect: async () => client,
            query: client.query.bind(client)
        }
    };
}

function depositRow(overrides = {}) {
    return {
        id: 10,
        business_context: 'event_genix',
        banquet_group_id: 'BQ-1',
        primary_booking_id: 'BK-1',
        lead_id: 5,
        customer_id: 7,
        accountant_task_id: null,
        client_name_snapshot: 'Client One',
        event_date: '2099-06-23',
        banquet_number_snapshot: 'BQ-1',
        amount: 1000,
        payment_method: 'cash',
        status: 'accountant_verified',
        source_kind: 'legacy_booking_extra_data',
        source_payload: { source_booking_id: 'BK-1', source_path: 'extra_data.banquetDeposit' },
        manager_reported_at: null,
        manager_reported_by: null,
        verified_at: '2099-06-01T10:00:00.000Z',
        verified_by: 9,
        corrected_at: null,
        corrected_by: null,
        finance_transaction_id: null,
        meta: { booking_context: { paid_amount: 999 } },
        created_at: '2099-06-01T09:00:00.000Z',
        updated_at: '2099-06-01T10:00:00.000Z',
        ...overrides
    };
}

test('269 migration copies explicit deposit JSON only and keeps paid_amount as warning context', () => {
    const sql = fs.readFileSync(path.join(ROOT, 'db', 'migrations', '269_banquet_deposits.sql'), 'utf8');

    assert.match(sql, /MIGRATION_KIND: mixed/);
    assert.match(sql, /DATA_SCOPE: explicit deposit JSON in bookings\.extra_data only/i);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS banquet_deposits/);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS idx_banquet_deposits_legacy_source_unique/);
    assert.match(sql, /ON CONFLICT DO NOTHING/);
    assert.match(sql, /'source_value', cr\.source_value/);
    assert.match(sql, /'all_explicit_deposit_markers', am\.markers/);
    assert.match(sql, /'original_extra_data', cr\.original_extra_data/);
    assert.match(sql, /'paid_amount_ignored'/);
    assert.match(sql, /b\.paid_amount AS booking_paid_amount/);
    assert.doesNotMatch(sql, /INSERT INTO finance_transactions/i);
    assert.doesNotMatch(sql, /UPDATE finance_transactions/i);

    const normalizedBlock = sql.slice(
        sql.indexOf('normalized_candidates AS'),
        sql.indexOf('enriched_candidates AS')
    );
    assert.match(normalizedBlock, /pc\.parsed_amount/);
    assert.doesNotMatch(normalizedBlock, /booking_paid_amount/i);
});

test('manager deposit upsert does not overwrite accounting-confirmed amount fields', () => {
    const service = fs.readFileSync(path.join(ROOT, 'services', 'banquetDeposits.js'), 'utf8');
    const amountMarker = service.indexOf('SET expected_amount = $1');
    assert.ok(amountMarker >= 0, 'manager deposit amount update SQL should exist');
    const updateStart = service.lastIndexOf('UPDATE banquet_deposits', amountMarker);
    assert.ok(updateStart >= 0, 'manager deposit update SQL should exist');
    const updateBlock = service.slice(updateStart, service.indexOf('WHERE id = $13', amountMarker));

    assert.match(updateBlock, /expected_amount = \$1/);
    assert.match(updateBlock, /amount = CASE/);
    assert.match(updateBlock, /paid_amount IS NULL/);
    assert.match(updateBlock, /payment_method IS NULL/);
    assert.match(updateBlock, /verified_at IS NULL/);
    assert.match(updateBlock, /verified_by IS NULL/);
    assert.doesNotMatch(updateBlock, /amount = \$1,\s*manager_status/);
});

test('getDepositProjectionForBooking reads copied deposit and ignores paid_amount as amount', async () => {
    const fixture = fakeDb(async text => {
        if (/FROM bookings b/i.test(text)) {
            return {
                rows: [{
                    id: 'BK-1',
                    business_context: 'event_genix',
                    customer_id: 7,
                    date: '2099-06-23',
                    label: 'Booking label',
                    group_name: 'Group label',
                    status: 'confirmed',
                    payment_method: 'cash',
                    payment_status: 'partial',
                    paid_amount: 999
                }]
            };
        }
        if (/FROM banquet_group_bookings bgb/i.test(text)) {
            return {
                rows: [{
                    group_id: 'BQ-1',
                    group_role: 'primary',
                    group_business_context: 'event_genix',
                    primary_booking_id: 'BK-1',
                    group_customer_id: 7,
                    group_date: '2099-06-23',
                    group_name: 'Banquet group',
                    group_status: 'active',
                    group_source: 'manual'
                }]
            };
        }
        if (/FROM \(\s*SELECT l\.\*/i.test(text)) {
            return { rows: [{ id: 5, business_context: 'event_genix', client_name: 'Lead Client', booking_id: 'BK-1' }] };
        }
        if (/FROM customers\s+WHERE id = \$1/i.test(text)) {
            return { rows: [{ id: 7, business_context: 'event_genix', name: 'Customer Client', lead_id: 5 }] };
        }
        if (/FROM banquet_deposits/i.test(text)) {
            return { rows: [depositRow()] };
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const projection = await getDepositProjectionForBooking('BK-1', 'event_genix', { db: fixture.db });

    assert.equal(projection.state, 'verified');
    assert.equal(projection.deposit.amount, 1000);
    assert.equal(projection.deposit.meta.booking_context.paid_amount, 999);
    assert.equal(projection.display.amount, 1000);
});

test('cleared manager deposit fields project manager status as empty without deleting canonical row', async () => {
    const fixture = fakeDb(async text => {
        if (/FROM bookings b/i.test(text)) {
            return {
                rows: [{
                    id: 'BK-1',
                    business_context: 'event_genix',
                    customer_id: 7,
                    date: '2099-06-23',
                    label: 'Banquet booking',
                    program_name: 'Banquet booking'
                }]
            };
        }
        if (/FROM banquet_group_bookings bgb/i.test(text)) {
            return {
                rows: [{
                    group_id: 'BQ-1',
                    group_role: 'primary',
                    group_business_context: 'event_genix',
                    primary_booking_id: 'BK-1',
                    group_customer_id: 7,
                    group_date: '2099-06-23',
                    group_name: 'Banquet group',
                    group_status: 'active',
                    group_source: 'manual'
                }]
            };
        }
        if (/FROM \(\s*SELECT l\.\*/i.test(text)) {
            return { rows: [] };
        }
        if (/FROM customers\s+WHERE id = \$1/i.test(text)) {
            return { rows: [{ id: 7, business_context: 'event_genix', name: 'Customer Client', lead_id: null }] };
        }
        if (/FROM banquet_deposits/i.test(text)) {
            return {
                rows: [depositRow({
                    amount: 1800,
                    expected_amount: null,
                    paid_amount: 1800,
                    payment_method: 'cash',
                    manager_status: 'Очікуємо оплату',
                    due_date: null,
                    manager_note: null,
                    status: 'accountant_verified',
                    accounting_status: 'Підтверджено'
                })]
            };
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const projection = await getDepositProjectionForBooking('BK-1', 'event_genix', { db: fixture.db });

    assert.ok(projection.deposit, 'canonical row should still project');
    assert.equal(projection.deposit.id, 10);
    assert.equal(projection.deposit.expectedAmount, null);
    assert.equal(projection.deposit.paidAmount, 1800);
    assert.equal(projection.deposit.managerStatus, null);
    assert.equal(projection.managerStatus, null);
    assert.equal(projection.display.managerStatus, null);
});

test('createOrLoadDepositHandoff reuses existing handoff instead of duplicating deposit rows', async () => {
    const fixture = fakeDb(async text => {
        if (/FROM leads\s+WHERE id = \$1/i.test(text)) {
            return {
                rows: [{
                    id: 15,
                    business_context: 'event_genix',
                    client_name: 'Existing Handoff Lead',
                    event_date: '2099-07-01',
                    booking_id: null,
                    status: 'booked',
                    pipeline_stage: 'deposit_received'
                }]
            };
        }
        if (/FROM customers c/i.test(text)) return { rows: [] };
        if (/FROM banquet_deposits/i.test(text)) {
            return {
                rows: [depositRow({
                    id: 55,
                    banquet_group_id: null,
                    primary_booking_id: null,
                    lead_id: 15,
                    accountant_task_id: 880,
                    status: 'needs_booking_link',
                    source_payload: { original: { stage: 'deposit_received' } }
                })]
            };
        }
        if (/INSERT INTO banquet_deposits/i.test(text)) {
            throw new Error('duplicate deposit insert must not run');
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const result = await createOrLoadDepositHandoff({
        leadId: 15,
        businessContext: 'event_genix',
        sourcePayload: { stage: 'deposit_received' },
        user: { id: 3 }
    }, { pool: fixture.pool });

    assert.equal(result.created, false);
    assert.equal(result.deposit.id, 55);
    assert.equal(result.deposit.accountantTaskId, 880);
    assert.deepEqual(result.deposit.sourcePayload.original, { stage: 'deposit_received' });
    assert.equal(fixture.queries.some(query => /INSERT INTO banquet_deposits/i.test(query.text)), false);
});

test('createOrLoadDepositHandoff creates actionable needs_booking_link row when lead has no booking', async () => {
    let insertParams = null;
    const fixture = fakeDb(async (text, params) => {
        if (/FROM leads\s+WHERE id = \$1/i.test(text)) {
            return {
                rows: [{
                    id: 15,
                    business_context: 'event_genix',
                    client_name: 'Lead Without Booking',
                    event_date: '2099-07-01',
                    booking_id: null,
                    status: 'booked',
                    pipeline_stage: 'deposit_received'
                }]
            };
        }
        if (/FROM customers c/i.test(text)) return { rows: [] };
        if (/FROM banquet_deposits/i.test(text)) return { rows: [] };
        if (/INSERT INTO banquet_deposits/i.test(text)) {
            insertParams = params;
            return {
                rows: [depositRow({
                    id: 55,
                    banquet_group_id: null,
                    primary_booking_id: null,
                    lead_id: 15,
                    customer_id: null,
                    client_name_snapshot: params[6],
                    event_date: params[7],
                    banquet_number_snapshot: params[8],
                    amount: params[9],
                    payment_method: params[10],
                    status: params[11],
                    source_kind: params[12],
                    source_payload: JSON.parse(params[13]),
                    manager_reported_at: params[14],
                    manager_reported_by: params[15],
                    meta: JSON.parse(params[16])
                })]
            };
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const result = await createOrLoadDepositHandoff({
        leadId: 15,
        businessContext: 'event_genix',
        sourcePayload: { stage: 'deposit_received' },
        user: { id: 3 }
    }, { pool: fixture.pool });

    assert.equal(result.created, true);
    assert.equal(result.projection.state, 'pending');
    assert.equal(result.projection.status, 'needs_booking_link');
    assert.equal(result.projection.needsBookingLink, true);
    assert.equal(insertParams[9], null);
    assert.equal(insertParams[11], 'needs_booking_link');
    assert.equal(JSON.parse(insertParams[13]).original.stage, 'deposit_received');
    assert.deepEqual(
        fixture.queries.map(query => String(query.text).trim()).filter(text => /^(BEGIN|COMMIT)$/i.test(text)),
        ['BEGIN', 'COMMIT']
    );
});

test('confirmDeposit verifies linked deposit with validated amount and payment method', async () => {
    let updateParams = null;
    const fixture = fakeDb(async (text, params) => {
        if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) {
            return { rows: [depositRow({ status: 'manager_reported', amount: null, payment_method: null })] };
        }
        if (/UPDATE banquet_deposits/i.test(text)) {
            updateParams = params;
            return {
                rows: [depositRow({
                    amount: params[0],
                    payment_method: params[1],
                    status: params[2],
                    client_name_snapshot: params[3] || 'Client One',
                    event_date: params[4] || '2099-06-23',
                    banquet_number_snapshot: params[5] || 'BQ-1',
                    source_payload: JSON.parse(params[6]),
                    verified_at: params[7],
                    verified_by: params[8],
                    meta: JSON.parse(params[9])
                })]
            };
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const result = await confirmDeposit({
        depositId: 10,
        businessContext: 'event_genix',
        amount: '2500',
        paymentMethod: 'card',
        receivedDate: '2099-06-22',
        actor: { id: 9 },
        sourcePayload: { checkedBy: 'accountant' }
    }, { pool: fixture.pool });

    assert.equal(updateParams[0], 2500);
    assert.equal(updateParams[1], 'card');
    assert.equal(updateParams[2], 'accountant_verified');
    assert.equal(result.projection.state, 'verified');
    assert.equal(result.deposit.sourcePayload.accountantConfirmation.receivedDate, '2099-06-22');
    assert.equal(fixture.queries.some(query => /finance_transactions/i.test(query.text)), false);
});

test('confirmDeposit rejects unsupported payment method before update', async () => {
    const fixture = fakeDb(async text => {
        if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) {
            return { rows: [depositRow({ status: 'manager_reported' })] };
        }
        if (/UPDATE banquet_deposits/i.test(text)) {
            throw new Error('update must not run');
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    await assert.rejects(
        () => confirmDeposit({
            depositId: 10,
            businessContext: 'event_genix',
            amount: 1000,
            paymentMethod: 'wire'
        }, { pool: fixture.pool }),
        err => err instanceof BanquetDepositError && err.code === 'VALIDATION_PAYMENT_METHOD_INVALID'
    );
});

function confirmedRetryRow(status = 'accountant_verified') {
    const receivedDate = '2099-06-01';
    const verifiedAt = '2099-06-01T00:00:00.000Z';
    return depositRow({ status, paid_amount: 1000, accounting_status: 'Підтверджено',
        corrected_at: status === 'corrected' ? '2099-06-02T00:00:00.000Z' : null,
        corrected_by: status === 'corrected' ? 11 : null,
        source_payload: { accountantConfirmation: {
            source: 'banquetDeposits.confirmDeposit', receivedDate, verifiedAt,
            sourcePayload: { receipt: 'LOCAL-ONLY' }
        } },
        meta: { accountantConfirmation: { receivedDate, verifiedAt, note: null } }
    });
}

for (const status of ['accountant_verified', 'corrected', 'needs_booking_link']) {
    test(`confirmDeposit identical ${status} retry preserves history without an UPDATE`, async () => {
        const row = confirmedRetryRow(status);
        if (status === 'needs_booking_link') row.primary_booking_id = null;
        const fixture = fakeDb(async text => {
            if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) return { rows: [row] };
            throw new Error('An identical confirmation must not write a correction');
        });
        const result = await confirmDeposit({ depositId: 10, businessContext: 'event_genix', amount: '1000',
            paymentMethod: 'cash', receivedDate: '2099-06-01', actor: { id: 12 },
            sourcePayload: { receipt: 'LOCAL-ONLY' } }, { pool: fixture.pool });
        assert.equal(result.deposit.status, status);
        assert.equal(result.deposit.verifiedBy, 9);
        assert.equal(result.deposit.correctedAt, row.corrected_at);
        assert.equal(result.deposit.updatedAt, row.updated_at);
        assert.equal(fixture.queries.some(query => /UPDATE/i.test(query.text) && !/FOR UPDATE/i.test(query.text)), false);
    });
}

for (const change of [{ amount: 1500 }, { paymentMethod: 'card' }, { note: 'Actual correction' },
    { sourcePayload: { receipt: 'DIFFERENT-LOCAL-RECEIPT' } }, { receivedDate: '2099-06-02' }]) {
    test(`confirmDeposit retains genuine correction for changed ${Object.keys(change)[0]}`, async () => {
        let updated = false;
        const fixture = fakeDb(async (text, params) => {
            if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) return { rows: [confirmedRetryRow()] };
            if (/UPDATE banquet_deposits/i.test(text)) {
                updated = true;
                assert.equal(params[2], 'corrected');
                return { rows: [depositRow({ status: params[2], amount: params[0], paid_amount: params[0] })] };
            }
            throw new Error('Unexpected query');
        });
        await confirmDeposit({ depositId: 10, businessContext: 'event_genix', amount: 1000,
            paymentMethod: 'cash', receivedDate: '2099-06-01', actor: { id: 12 },
            sourcePayload: { receipt: 'LOCAL-ONLY' }, ...change }, { pool: fixture.pool });
        assert.equal(updated, true);
    });
}

test('confirmDeposit records the moment of confirmation, not the midnight of the received day', async () => {
    let update;
    const fixture = fakeDb(async (text, params) => {
        if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) return { rows: [depositRow({ status: 'manager_reported', verified_at: null, verified_by: null })] };
        if (/UPDATE banquet_deposits/i.test(text)) {
            update = { text, params };
            return { rows: [depositRow({ paid_amount: params[0], status: params[2] })] };
        }
        throw new Error('Unexpected query');
    });
    const started = Date.now();
    await confirmDeposit({ depositId: 10, businessContext: 'event_genix', amount: 1000, paymentMethod: 'cash',
        receivedDate: '2026-06-01', actor: { id: 12 } }, { pool: fixture.pool });
    assert.ok(Date.parse(update.params[7]) >= started);
    assert.match(update.text, /verified_at = CASE WHEN accounting_status = 'Підтверджено'\s+THEN COALESCE\(verified_at, \$8\) ELSE \$8 END/);
    assert.equal(JSON.parse(update.params[9]).accountantConfirmation.receivedDate, '2026-06-01');
});

test('confirmDeposit validates an already verified replay before accepting it', async () => {
    const fixture = fakeDb(async text => {
        if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) return { rows: [confirmedRetryRow()] };
        throw new Error('Invalid replay must not update');
    });
    await assert.rejects(() => confirmDeposit({ depositId: 10, businessContext: 'event_genix', amount: 0,
        paymentMethod: 'cash', receivedDate: '2099-06-01', sourcePayload: { receipt: 'LOCAL-ONLY' } },
    { pool: fixture.pool }), error => error instanceof BanquetDepositError);
});

test('attachAccountantTask links task id without marking accountant correction', async () => {
    let updateParams = null;
    const fixture = fakeDb(async (text, params) => {
        if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) {
            return { rows: [depositRow({ accountant_task_id: null, corrected_at: null, corrected_by: null })] };
        }
        if (/UPDATE banquet_deposits/i.test(text)) {
            updateParams = params;
            return {
                rows: [depositRow({
                    accountant_task_id: params[0],
                    source_payload: JSON.parse(params[1]),
                    meta: JSON.parse(params[2]),
                    corrected_at: null,
                    corrected_by: null
                })]
            };
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const result = await attachAccountantTask({
        depositId: 10,
        businessContext: 'event_genix',
        accountantTaskId: 88,
        sourcePayload: { source: 'lead_hook' }
    }, { pool: fixture.pool });

    assert.equal(updateParams[0], 88);
    assert.equal(result.deposit.accountantTaskId, 88);
    assert.equal(result.deposit.correctedAt, null);
    assert.equal(result.deposit.correctedBy, null);
    assert.equal(result.deposit.sourcePayload.accountantTask.taskId, 88);
});

test('deposit date-only values keep the Kyiv calendar day when a booking moves without a deposit patch', async () => {
    const originalZone = process.env.TZ;
    try {
        process.env.TZ = 'Europe/Kyiv';
        const original = new Date(2099, 2, 1);
        const next = new Date(2099, 6, 1);
        const fixture = fakeDb(async (text, params) => {
            if (/FROM banquet_deposits/i.test(text)) {
                return { rows: [depositRow({ event_date: original, due_date: next })] };
            }
            assert.match(text, /UPDATE banquet_deposits SET event_date/);
            assert.match(text, /status <> 'cancelled'/);
            assert.deepEqual(params, ['2099-07-01', 'BK-1', 'event_genix']);
            return { rows: [], rowCount: 1 };
        });
        const projection = await getDepositProjectionById({ depositId: 10, businessContext: 'event_genix' }, null, { db: fixture.db });
        assert.equal(projection.deposit.eventDate, '2099-03-01');
        assert.equal(projection.deposit.dueDate, '2099-07-01');
        const before = { id: 'BK-1', date: original };
        await syncDepositEventDate(fixture.db, before, { ...before, date: next }, 'event_genix');
        await syncDepositEventDate(fixture.db, before, before, 'event_genix');
        await syncDepositEventDate(fixture.db, before, { ...before, date: next, linked_to: 'BK-A' }, 'event_genix');
        assert.equal(fixture.queries.length, 2);
    } finally {
        if (originalZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalZone;
    }
});

test('getDepositProjectionById reads canonical deposit by id and business context', async () => {
    const fixture = fakeDb(async (text, params) => {
        if (/FROM banquet_deposits/i.test(text) && /WHERE id = \$1/i.test(text)) {
            assert.deepEqual(params, [10, 'event_genix']);
            return { rows: [depositRow({ status: 'needs_booking_link', primary_booking_id: null, banquet_group_id: null })] };
        }
        throw new Error(`Unexpected query: ${text}`);
    });

    const projection = await getDepositProjectionById({ depositId: 10, businessContext: 'event_genix' }, null, { db: fixture.db });

    assert.equal(projection.deposit.id, 10);
    assert.equal(projection.status, 'needs_booking_link');
    assert.equal(projection.needsBookingLink, true);
});

function accountingFixture(row = {}) {
    let params = null;
    const fixture = fakeDb(async (text, values) => {
        if (/FROM banquet_deposits/i.test(text) && /FOR UPDATE/i.test(text)) return { rows: [depositRow(row)] };
        if (/UPDATE banquet_deposits/i.test(text)) {
            params = values;
            assert.doesNotMatch(text, /COALESCE\(\$1, expected_amount/, 'the expected amount is not received money');
            assert.match(text, /verified_at = CASE WHEN accounting_status = 'Підтверджено' AND \$4::varchar = 'Підтверджено'\s+THEN COALESCE\(verified_at, \$7\) ELSE \$7 END/,
                'saving a confirmed deposit again keeps its day');
            return { rows: [depositRow({ ...row, paid_amount: values[0], amount: values[0] ?? row.amount, status: values[2], accounting_status: values[3] })] };
        }
        throw new Error(`Unexpected query: ${text}`);
    });
    return { fixture, params: () => params };
}

for (const accountingStatus of ['Оплату не знайдено', 'Сума не збігається']) {
    for (const previous of ['manager_reported', 'accountant_verified', 'corrected']) {
        test(`"${accountingStatus}" after ${previous} is not collected money`, async () => {
            const { fixture, params } = accountingFixture({ status: previous, amount: 4000, expected_amount: 4000 });
            const result = await verifyDepositAccounting(
                { depositId: 10, businessContext: 'event_genix', accountingStatus, actor: { id: 9 } },
                { pool: fixture.pool }
            );
            assert.equal(params()[0], null);
            assert.equal(params()[2], 'manager_reported');
            assert.equal(result.projection.state, 'problem');
            assert.equal(result.projection.display.isVerified, false);
        });
    }
}

test('a problem decision keeps the missing booking link visible', async () => {
    const { fixture, params } = accountingFixture({ status: 'needs_booking_link', amount: 4000 });
    await verifyDepositAccounting(
        { depositId: 10, businessContext: 'event_genix', accountingStatus: 'Оплату не знайдено' },
        { pool: fixture.pool }
    );
    assert.equal(params()[2], 'needs_booking_link');
});

test('one rule decides whether a deposit is collected money', () => {
    const cases = [
        [{ status: 'accountant_verified', accountingStatus: 'Підтверджено' }, 'verified'],
        [{ status: 'corrected', accountingStatus: 'Підтверджено' }, 'verified'],
        [{ status: 'corrected', accountingStatus: 'Оплату не знайдено' }, 'problem'],
        [{ status: 'corrected', accountingStatus: 'Сума не збігається' }, 'problem'],
        [{ status: 'manager_reported', accountingStatus: 'На перевірці' }, 'pending'],
        [{ status: 'cancelled', accountingStatus: 'Підтверджено' }, 'cancelled'],
        [{ status: 'accountant_verified' }, 'verified'],
        [{ status: 'manager_reported' }, 'pending'],
        [{}, 'missing']
    ];
    for (const [input, expected] of cases) assert.equal(depositMoneyState(input), expected, JSON.stringify(input));
    assert.match(collectedMinorSql, /d\.accounting_status = 'Підтверджено' AND d\.status <> 'cancelled' AND d\.paid_amount > 0/);
    assert.doesNotMatch(collectedMinorSql, /d\.amount/);
    assert.match(collectedMinorSql, /ft\.type = 'payment'[\s\S]*\* 100 \+ COALESCE\(/, 'recorded payments are added to the deposit');
});

test('confirmed money needs a payment method, whole hryvnias and a decision', async () => {
    const save = async (input, row = {}) => {
        const { fixture, params } = accountingFixture({ amount: 4000, expected_amount: 4000, payment_method: null, ...row });
        await verifyDepositAccounting(
            { depositId: 10, businessContext: 'event_genix', accountingStatus: 'Підтверджено', paidAmount: 4000, ...input },
            { pool: fixture.pool }
        );
        return params();
    };
    await assert.rejects(save({}), { message: 'Вкажіть, як оплатили: готівкою чи карткою' });
    await assert.rejects(save({ paymentMethod: 'cash', paidAmount: '4000.50' }), { message: /цілих гривнях/ });
    await assert.rejects(save({ paymentMethod: 'cash', paidAmount: null }), { message: 'Вкажіть суму завдатку' });
    await assert.rejects(save({ paymentMethod: 'cash', accountingStatus: '' }), { message: 'Оберіть рішення за завдатком' });
    assert.deepEqual((await save({ paymentMethod: 'cash' })).slice(0, 4), [4000, 'cash', 'accountant_verified', 'Підтверджено']);
    assert.equal((await save({}, { payment_method: 'card' }))[0], 4000, 'the stored method is enough');
    assert.equal((await save({ accountingStatus: 'Оплату не знайдено', paidAmount: null }))[0], null);
});

test('the queue lists what waits for a decision and counts every status', async () => {
    const calls = [];
    const fixture = fakeDb(async (text, params) => {
        calls.push({ text, params });
        if (/GROUP BY accounting_status/.test(text)) {
            return { rows: [
                { accounting_status: 'На перевірці', count: 39, without_amount: 20 },
                { accounting_status: 'Не перевірено', count: 1, without_amount: 0 },
                { accounting_status: 'Підтверджено', count: 5, without_amount: 1 }
            ] };
        }
        return { rows: [depositRow({ accounting_status: 'На перевірці' })] };
    });
    const list = async (accountingStatus, offset) => {
        const result = await listDepositsForAccounting({ businessContext: 'event_genix', accountingStatus, offset }, { db: fixture.db });
        return { result, params: calls.at(-1).params, text: calls.at(-1).text };
    };
    const pending = await list('pending', '200');
    assert.deepEqual(pending.params.slice(2), [['Не перевірено', 'На перевірці'], false, 200]);
    assert.equal(pending.result.count, 40);
    assert.deepEqual(pending.result.counts, {
        all: 45, pending: 40, noAmount: 20,
        byStatus: { 'На перевірці': 39, 'Не перевірено': 1, 'Підтверджено': 5 }
    });
    assert.equal(pending.result.hasMore, false);
    assert.doesNotMatch(pending.text, /UPDATE/);
    const empty = await list('no_amount');
    assert.deepEqual(empty.params.slice(2), [['Не перевірено', 'На перевірці'], true, 0]);
    assert.equal(empty.result.count, 20);
    assert.deepEqual((await list('Підтверджено')).params.slice(2), [['Підтверджено'], false, 0]);
    const all = await list('all', 'oops');
    assert.deepEqual(all.params.slice(2), [null, false, 0]);
    assert.equal(all.result.count, 45);
    await assert.rejects(list('щось'), { message: 'Невідомий стан перевірки завдатку' });
});
