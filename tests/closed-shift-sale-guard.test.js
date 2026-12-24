const test = require('node:test');
const assert = require('node:assert/strict');

const {
    guardPaidPreSubmitSalesForClosedShift,
    hasPostSubmitStageEvidence,
    postSubmitStageEvidenceSql
} = require('../services/payments/closedShiftSaleGuard');

const SIGNAL_FIELDS = Object.freeze([
    'jobExternalStage',
    'payloadExternalStage',
    'operationExternalStage',
    'requestSnapshotExternalStage'
]);

test('any durable post-submit stage signal wins over stale pre-submit signals', async t => {
    for (const stage of ['sale_submit', 'receipt_lookup', 'complete']) {
        for (const field of SIGNAL_FIELDS) {
            await t.test(`${field}:${stage}`, () => {
                const evidence = {
                    jobExternalStage: 'auth',
                    payloadExternalStage: 'readiness',
                    operationExternalStage: 'receipt_validation',
                    requestSnapshotExternalStage: 'auth',
                    [field]: `  ${stage.toUpperCase()}  `
                };

                assert.equal(hasPostSubmitStageEvidence(evidence), true);
            });
        }
    }
});

test('only genuine pre-submit signals remain eligible for automatic closed-shift blocking', () => {
    assert.equal(hasPostSubmitStageEvidence({
        jobExternalStage: 'auth',
        payloadExternalStage: 'readiness',
        operationExternalStage: 'receipt_validation',
        requestSnapshotExternalStage: ''
    }), false);
    assert.equal(hasPostSubmitStageEvidence({}), false);
});

test('SQL predicate checks every stage source independently instead of trusting COALESCE order', () => {
    const sql = postSubmitStageEvidenceSql('job', 'operation', '$9');

    assert.match(sql, /EXISTS\s*\(/);
    assert.match(sql, /job\.external_stage/);
    assert.match(sql, /job\.payload->>'external_stage'/);
    assert.match(sql, /operation\.external_stage/);
    assert.match(sql, /operation\.request_snapshot->>'external_stage'/);
    assert.match(sql, /LOWER\(observed_stage\.stage\) = ANY\(\$9::text\[\]\)/);
    assert.doesNotMatch(sql, /COALESCE/i);
});

test('closed-shift guard applies the any-evidence predicate to active and queued jobs', async () => {
    const statements = [];
    const client = {
        async query(sql, parameters) {
            statements.push({ sql, parameters });
            return { rows: [] };
        }
    };

    const result = await guardPaidPreSubmitSalesForClosedShift(client, {
        fiscalProfileId: 11,
        fiscalRegisterId: 22,
        fiscalShiftId: 33,
        providerShiftId: 'provider-shift-33'
    });

    assert.deepEqual(result, { blocked: 0, activeObserved: 0 });
    assert.equal(statements.length, 2);

    const activeSql = statements[0].sql;
    const queuedSql = statements[1].sql;
    for (const sql of [activeSql, queuedSql]) {
        assert.match(sql, /AND NOT EXISTS\s*\(/);
        assert.match(sql, /job\.external_stage/);
        assert.match(sql, /job\.payload->>'external_stage'/);
        assert.match(sql, /operation\.external_stage/);
        assert.match(sql, /operation\.request_snapshot->>'external_stage'/);
        assert.doesNotMatch(sql, /COALESCE\s*\(\s*NULLIF\([^)]*external_stage/i);
    }
    assert.match(activeSql, /ANY\(\$5::text\[\]\)/);
    assert.match(queuedSql, /ANY\(\$6::text\[\]\)/);
    assert.deepEqual(statements[0].parameters[4], ['sale_submit', 'receipt_lookup', 'complete']);
    assert.deepEqual(statements[1].parameters[5], ['sale_submit', 'receipt_lookup', 'complete']);
});

// Which day a shift belongs to (services/payments/shiftDay.js)
const {
    hasShiftStoppedTakingSales,
    isShiftCloseReminderDue,
    isShiftFromPreviousDay,
    saleMayFinishInPreviousDayShift
} = require('../services/payments/shiftDay');

// Kyiv is UTC+2 in December and UTC+3 in July.
const shift = opened => ({ status: 'open', opened_at: opened });

test('a shift belongs to a previous day by the Kyiv calendar, not by UTC or by age', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    assert.equal(isShiftFromPreviousDay(opened, new Date('2026-12-23T21:59:59Z')), false);
    assert.equal(isShiftFromPreviousDay(opened, new Date('2026-12-23T22:00:00Z')), true);

    const summer = shift('2026-07-01T08:00:00Z');
    assert.equal(isShiftFromPreviousDay(summer, new Date('2026-07-01T20:59:59Z')), false);
    assert.equal(isShiftFromPreviousDay(summer, new Date('2026-07-01T21:00:00Z')), true);
});

test('the provider opening time wins over the local one', () => {
    const opened = { status: 'open', opened_at: '2026-12-22T21:59:00Z', provider_opened_at: '2026-12-22T22:00:30Z' };
    assert.equal(isShiftFromPreviousDay(opened, new Date('2026-12-23T10:00:00Z')), false);
});

test('a closed shift or a shift without an opening time never blocks sales', () => {
    const now = new Date('2026-12-24T10:00:00Z');
    assert.equal(isShiftFromPreviousDay({ status: 'closing', opened_at: '2026-12-20T10:00:00Z' }, now), false);
    assert.equal(isShiftFromPreviousDay({ status: 'open' }, now), false);
    assert.equal(isShiftFromPreviousDay({ status: 'open', opened_at: 'broken' }, now), false);
    assert.equal(isShiftFromPreviousDay(null, now), false);
});

test('only a sale started minutes before midnight may finish in the previous shift', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    const now = new Date('2026-12-23T22:10:00Z');
    assert.equal(saleMayFinishInPreviousDayShift(opened, '2026-12-23T21:55:00Z', now), true);
    assert.equal(saleMayFinishInPreviousDayShift(opened, '2026-12-23T22:05:00Z', now), false);
    assert.equal(saleMayFinishInPreviousDayShift(opened, '2026-12-23T21:30:00Z', now), false);
    assert.equal(saleMayFinishInPreviousDayShift(opened, null, now), false);
});

test('a shift counts as stopped only when no sale can finish in it any more', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    assert.equal(hasShiftStoppedTakingSales(opened, new Date('2026-12-23T21:59:59Z')), false);
    assert.equal(hasShiftStoppedTakingSales(opened, new Date('2026-12-23T22:29:59Z')), false, 'a late sale may still finish');
    assert.equal(hasShiftStoppedTakingSales(opened, new Date('2026-12-23T22:30:00Z')), true);
    assert.equal(hasShiftStoppedTakingSales({ ...opened, status: 'closing' }, new Date('2026-12-24T08:00:00Z')), true);

    const lastSale = '2026-12-23T21:59:59.999Z';
    for (const now of ['2026-12-23T22:29:59.999Z', '2026-12-23T22:30:00Z'].map(value => new Date(value))) {
        assert.notEqual(
            hasShiftStoppedTakingSales(opened, now),
            saleMayFinishInPreviousDayShift(opened, lastSale, now),
            'closing opens exactly when the last sale can no longer finish'
        );
    }

    const now = new Date('2026-12-24T08:00:00Z');
    assert.equal(hasShiftStoppedTakingSales(shift('2026-12-24T07:00:00Z'), now), false, 'today needs the acceptance switch');
    for (const broken of [null, { status: 'open' }, { status: 'open', opened_at: 'broken' }, { ...opened, status: 'closed' }]) {
        assert.equal(hasShiftStoppedTakingSales(broken, now), false);
    }
});

test('the close reminder shows only in the evening of the shift day', () => {
    const opened = shift('2026-12-23T08:00:00Z');
    assert.equal(isShiftCloseReminderDue(opened, new Date('2026-12-23T17:59:00Z')), false);
    assert.equal(isShiftCloseReminderDue(opened, new Date('2026-12-23T18:00:00Z')), true);
    assert.equal(isShiftCloseReminderDue(opened, new Date('2026-12-24T18:00:00Z')), false);
    assert.equal(isShiftCloseReminderDue({ ...opened, status: 'closed' }, new Date('2026-12-23T18:00:00Z')), false);
});
