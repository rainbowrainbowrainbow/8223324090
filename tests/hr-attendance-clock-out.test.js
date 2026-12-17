const test = require('node:test');
const assert = require('node:assert/strict');

const {
    allocateAttendanceToSegments,
    attendanceSpansMidnight,
    calculateHrClockOutPayroll,
    HR_ATTENDANCE_PLAN_SOURCES,
    isAttendanceRecordOpen,
    recordAttendanceClockOut,
    summarizeHrTodayItems,
    isHrTodayShiftExpected
} = require('../services/hrAttendance');
const { isAttendanceRecordOpen: sharedIsAttendanceRecordOpen } = require('../js/hr-attendance-state');

test('terminal fallback recognizes overnight and midnight-ending plans from the attendance record', () => {
    assert.equal(attendanceSpansMidnight({ planned_start: '22:00', planned_end: '08:00' }), true);
    assert.equal(attendanceSpansMidnight({ planned_start: '18:00', planned_end: '00:00' }), true);
    assert.equal(attendanceSpansMidnight({ planned_start: '09:00', planned_end: '18:00' }), false);
    assert.equal(attendanceSpansMidnight({ planned_start: '08:00', planned_end: '08:00' }), false);
    assert.equal(attendanceSpansMidnight({}), false);
    assert.equal(attendanceSpansMidnight({
        compensation_snapshot: { plan: { segments: [
            { shiftStart: '23:00', shiftEnd: '02:00', startDayOffset: 0, endDayOffset: 1 },
            { shiftStart: '03:00', shiftEnd: '07:00', startDayOffset: 1, endDayOffset: 1 }
        ] } }
    }), true);
});

test('an explicit next-day segment retains existing manual review on the Kyiv DST transition', () => {
    const result = allocateAttendanceToSegments({
        recordDate: '2026-03-28',
        clockIn: '2026-03-28T22:00:00+02:00',
        clockOut: '2026-03-29T06:00:00+03:00',
        segments: [
            { professionKey: 'reception', shiftStart: '22:00', shiftEnd: '01:00', startDayOffset: 0, endDayOffset: 1 },
            { professionKey: 'reception', shiftStart: '01:00', shiftEnd: '06:00', startDayOffset: 1, endDayOffset: 1 }
        ]
    });
    assert.deepEqual(result.segmentAllocations.map(item => item.overlapMinutes), [180, 300]);
    const issue = result.allocationIssues.find(item => item.code === 'ATTENDANCE_TIMEZONE_TRANSITION_REVIEW_REQUIRED');
    assert.equal(issue.severity, 'manual_review');
    assert.equal(issue.elapsedMinutes, 420);
    assert.equal(issue.civilMinutes, 480);
});

function createClockOutDb(existing, options = {}) {
    const calls = [];
    const audits = [];
    const db = {
        async query(sql, params = []) {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            calls.push({ text, params });
            if (text.startsWith('SELECT *, updated_at::text AS record_version FROM hr_time_records')) return { rows: [existing] };
            if (text.includes('FROM hr_audit_log')) {
                if (Array.isArray(options.auditRows)) return { rows: options.auditRows };
                const planSource = options.auditPlanSource || HR_ATTENDANCE_PLAN_SOURCES.HR_SHIFT;
                return {
                    rows: [{
                        details: {
                            record_id: existing.id,
                            record_date: existing.record_date,
                            clock_in: existing.clock_in,
                            plan_source: planSource
                        }
                    }]
                };
            }
            if (text.includes('FROM hr_shifts hs')) return { rows: [] };
            if (/^SELECT s\.id, s\.role_type, COALESCE\(s\.is_active, true\) AS is_active/.test(text)) {
                return { rows: [{ id: existing.staff_id, role_type: 'manager', is_active: true }] };
            }
            if (text.includes('FROM staff_shift_preferences')) return { rows: [] };
            if (text.startsWith('UPDATE hr_time_records SET')) {
                return { rows: [{
                    ...existing,
                    clock_out: params[0],
                    total_worked_minutes: params[1],
                    late_minutes: params[2],
                    early_leave_minutes: params[3],
                    overtime_minutes: params[4],
                    status: params[5],
                    compensation_snapshot: params[6] ? JSON.parse(params[6]) : existing.compensation_snapshot
                }] };
            }
            if (text.startsWith('INSERT INTO hr_audit_log')) {
                audits.push(JSON.parse(params[2]));
                return { rows: [] };
            }
            throw new Error(`Unexpected SQL: ${text}`);
        }
    };
    return { db, calls, audits };
}

const baseRecord = {
    id: 91,
    staff_id: 7,
    record_date: '2026-07-17',
    clock_in: '2026-07-17T06:10:00.000Z',
    clock_out: null,
    planned_start: '09:00',
    planned_end: '18:00',
    late_minutes: 10,
    status: 'late'
};

test('an explicit night shift keeps its original record date and scopes the locked row', async () => {
    const { db, calls } = createClockOutDb({
        ...baseRecord,
        clock_in: '2026-07-17T19:00:00.000Z',
        planned_start: '22:00',
        planned_end: '02:00',
        late_minutes: 0,
        status: 'present'
    });
    const { record } = await recordAttendanceClockOut(db, {
        staffId: baseRecord.staff_id, recordId: baseRecord.id, businessContext: 'event_genix',
        recordDate: baseRecord.record_date, actualTime: '2026-07-17T23:00:00.000Z'
    });
    assert.match(calls[0].text, /AND id = \$3 AND COALESCE\(business_context, 'event_genix'\) = \$4 FOR UPDATE/);
    assert.deepEqual(calls[0].params, [7, '2026-07-17', 91, 'event_genix']);
    assert.equal(record.record_date, '2026-07-17');
    assert.equal(record.clock_out, '2026-07-17T23:00:00.000Z');
    assert.equal(record.total_worked_minutes, 240);
});

test('a stale close request cannot end a replacement arrival', async () => {
    const db = {
        async query(sql) {
            assert.match(sql, /^SELECT \*, updated_at::text AS record_version FROM hr_time_records/);
            return { rows: [baseRecord] };
        }
    };
    await assert.rejects(recordAttendanceClockOut(db, {
        staffId: baseRecord.staff_id,
        recordDate: baseRecord.record_date,
        expectedClockIn: '2026-07-17T06:00:00Z'
    }), { code: 'ATTENDANCE_ARRIVAL_CHANGED' });
});

test('a chosen departure must follow arrival and retains scheduled settlement', async () => {
    const { db, calls, audits } = createClockOutDb(baseRecord);
    const options = {
        staffId: baseRecord.staff_id,
        recordDate: baseRecord.record_date,
        settlementMode: 'scheduled_shift',
        now: '2026-07-17T15:00:00Z'
    };
    await assert.rejects(recordAttendanceClockOut(db, {
        ...options, actualTime: baseRecord.clock_in
    }), { code: 'ATTENDANCE_EXIT_BEFORE_ARRIVAL' });
    assert.equal(calls.some(call => call.text.startsWith('UPDATE hr_time_records')), false);

    const { record } = await recordAttendanceClockOut(db, {
        ...options, actualTime: '2026-07-17T14:30:00Z'
    });
    assert.equal(record.clock_out, '2026-07-17T14:30:00.000Z');
    assert.equal(record.total_worked_minutes, 540);
    assert.equal(record.early_leave_minutes, 30);
    assert.equal(audits[0].time_mode, 'chosen');
    assert.equal(record.compensation_snapshot.finalizedAt, '2026-07-17T15:00:00.000Z');
});

test('open attendance means clocked in without a recorded departure', () => {
    assert.equal(isAttendanceRecordOpen, sharedIsAttendanceRecordOpen);
    assert.equal(isAttendanceRecordOpen({ clock_in: baseRecord.clock_in, clock_out: null }), true);
    assert.equal(isAttendanceRecordOpen({ clock_in: baseRecord.clock_in, clock_out: '2026-07-17T14:30:00.000Z' }), false);
    assert.equal(isAttendanceRecordOpen({ clock_in: null, clock_out: null }), false);
});

test('HR Today summary counts only open attendance as on shift', () => {
    const rows = [
        { record: { status: 'present', clock_in: '2026-07-17T06:00:00.000Z', clock_out: null } },
        { record: { status: 'late', clock_in: '2026-07-17T06:12:00.000Z', clock_out: '2026-07-17T15:00:00.000Z', late_minutes: 12 } },
        { record: { status: 'early_leave', clock_in: '2026-07-17T06:00:00.000Z', clock_out: '2026-07-17T13:00:00.000Z', early_leave_minutes: 120 } },
        { record: { status: 'auto_closed', clock_in: '2026-07-17T06:00:00.000Z', clock_out: '2026-07-17T15:00:00.000Z', auto_closed: true } },
        { record: { status: 'sick', clock_in: null, clock_out: null } },
        { record: { status: 'vacation', clock_in: null, clock_out: null } },
        { record: null, shift: { planned_start: '09:00', planned_end: '18:00' } }
    ];

    assert.deepEqual(summarizeHrTodayItems(rows), {
        total_staff: 7,
        scheduled: 1,
        present: 1,
        late: 1,
        absent: 1,
        expected: 0,
        on_vacation: 1,
        sick: 1
    });
});

test('HR Today summary counts a scheduled person as absent only after planned start plus grace', () => {
    const rows = [
        { record: null, shift: { planned_start: '09:00:00', planned_end: '18:00:00' } },
        { record: null, shift: { planned_start: '15:30', planned_end: '22:00' } },
        { record: null, shift: null }
    ];
    const date = '2026-12-11';
    // 09:04 Kyiv (UTC+2 in December): the 09:00 shift is still inside the 5-minute grace.
    const early = summarizeHrTodayItems(rows, { date, now: new Date('2026-12-11T07:04:00Z') });
    assert.equal(early.absent, 0);
    assert.equal(early.expected, 2);
    assert.equal(early.scheduled, 2);
    // 09:05 Kyiv: grace is over for the morning shift; the 15:30 shift is still expected.
    const later = summarizeHrTodayItems(rows, { date, now: new Date('2026-12-11T07:05:00Z') });
    assert.equal(later.absent, 1);
    assert.equal(later.expected, 1);
    // A past date (review) and a call without a clock keep the strict count.
    assert.equal(summarizeHrTodayItems(rows, { date: '2026-12-10', now: new Date('2026-12-11T07:04:00Z') }).absent, 2);
    assert.equal(summarizeHrTodayItems(rows).absent, 2);
    assert.equal(isHrTodayShiftExpected({ planned_start: '23:50' }, { date, now: new Date('2026-12-11T21:40:00Z') }), true);
    assert.equal(isHrTodayShiftExpected({ planned_start: null }, { date, now: new Date('2026-12-11T05:00:00Z') }), false);
});

test('HR Today production-style closed rows do not inflate on-shift KPI', () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({
        staff_id: index + 1,
        record: {
            status: 'present',
            clock_in: '2026-07-17T06:00:00.000Z',
            clock_out: '2026-07-17T15:00:00.000Z'
        }
    }));

    assert.equal(summarizeHrTodayItems(rows).present, 0);
});

test('scheduled and actual settlement keep the same independent attendance facts', async () => {
    const results = [];
    for (const settlementMode of ['scheduled_shift', 'actual_time']) {
        const { db, audits } = createClockOutDb({ ...baseRecord });
        const result = await recordAttendanceClockOut(db, {
            staffId: 7,
            recordDate: '2026-07-17',
            settlementMode,
            method: settlementMode === 'scheduled_shift' ? 'manual' : 'face',
            source: settlementMode === 'scheduled_shift' ? 'hr_today' : 'staff_checkin',
            now: '2026-07-17T14:30:00.000Z'
        });
        results.push(result);

        assert.equal(result.record.clock_out, '2026-07-17T14:30:00.000Z');
        assert.equal(result.record.late_minutes, 10);
        assert.equal(result.record.early_leave_minutes, 30);
        assert.equal(result.record.overtime_minutes, 0);
        assert.equal(result.record.status, 'late');
        assert.equal(result.record.plan_source, 'hr_shift');
        assert.equal(result.planSource, 'hr_shift');
        assert.equal(result.plan.source, 'hr_shift');
        assert.equal(audits[0].record_id, 91);
        assert.equal(audits[0].plan_source, 'hr_shift');
        assert.equal(audits[0].early_leave_minutes, 30);
        assert.equal(audits[0].settlement_mode, settlementMode);
    }

    assert.equal(results[0].record.total_worked_minutes, 540);
    assert.equal(results[1].record.total_worked_minutes, 500);
});

test('overtime does not erase an existing late-arrival fact', () => {
    const payroll = calculateHrClockOutPayroll(baseRecord, {
        clockOut: '2026-07-17T15:30:00.000Z',
        recordDate: '2026-07-17',
        settlementMode: 'scheduled_shift'
    });

    assert.equal(payroll.lateMinutes, 10);
    assert.equal(payroll.earlyLeaveMinutes, 0);
    assert.equal(payroll.overtimeMinutes, 30);
    assert.equal(payroll.status, 'late');
    assert.equal(payroll.totalWorkedMinutes, 540);
});

test('early-leave and overtime grace boundaries activate only after fifteen minutes', () => {
    const scenarios = [
        { label: 'early 15', clockOut: '2026-07-17T14:45:00.000Z', early: 0, overtime: 0 },
        { label: 'early 16', clockOut: '2026-07-17T14:44:00.000Z', early: 16, overtime: 0 },
        { label: 'overtime 15', clockOut: '2026-07-17T15:15:00.000Z', early: 0, overtime: 0 },
        { label: 'overtime 16', clockOut: '2026-07-17T15:16:00.000Z', early: 0, overtime: 16 }
    ];

    for (const scenario of scenarios) {
        const payroll = calculateHrClockOutPayroll({
            ...baseRecord,
            clock_in: '2026-07-17T06:00:00.000Z',
            late_minutes: 0,
            status: 'present'
        }, {
            clockOut: scenario.clockOut,
            recordDate: '2026-07-17',
            settlementMode: 'actual_time'
        });

        assert.equal(payroll.earlyLeaveMinutes, scenario.early, `${scenario.label}: early leave`);
        assert.equal(payroll.overtimeMinutes, scenario.overtime, `${scenario.label}: overtime`);
    }
});

test('clock-out keeps attendance overtime separate from allocation overtime', () => {
    const earlyArrival = calculateHrClockOutPayroll({
        ...baseRecord,
        clock_in: '2026-07-17T05:55:00.000Z', // 08:55 Europe/Kyiv
        late_minutes: 0,
        status: 'present'
    }, {
        clockOut: '2026-07-17T15:00:00.000Z', // 18:00 Europe/Kyiv
        recordDate: '2026-07-17',
        settlementMode: 'actual_time'
    });

    assert.equal(earlyArrival.overtimeMinutes, 0);
    assert.equal(earlyArrival.allocation.overtimeMinutes, 5);

    const overtimeAfterGrace = calculateHrClockOutPayroll({
        ...baseRecord,
        clock_in: '2026-07-17T05:55:00.000Z',
        late_minutes: 0,
        status: 'present'
    }, {
        clockOut: '2026-07-17T15:16:00.000Z', // 18:16 Europe/Kyiv
        recordDate: '2026-07-17',
        settlementMode: 'actual_time'
    });

    assert.equal(overtimeAfterGrace.overtimeMinutes, 16);
    assert.equal(overtimeAfterGrace.allocation.overtimeMinutes, 21);

    const shortIntervalAfterShift = calculateHrClockOutPayroll({
        ...baseRecord,
        clock_in: '2026-07-17T15:30:00.000Z', // 18:30 Europe/Kyiv
        late_minutes: 0,
        status: 'present'
    }, {
        clockOut: '2026-07-17T15:40:00.000Z', // 18:40 Europe/Kyiv
        recordDate: '2026-07-17',
        settlementMode: 'actual_time'
    });

    // Г26: a clock-in after the planned end is "marked after the shift", not attendance overtime;
    // the manager confirms it. The allocation still pays the real interval outside the plan.
    assert.equal(shortIntervalAfterShift.overtimeMinutes, 0);
    assert.equal(shortIntervalAfterShift.lateMinutes, 0);
    assert.equal(shortIntervalAfterShift.status, 'after_shift');
    assert.equal(shortIntervalAfterShift.allocation.overtimeMinutes, 10);
    assert.equal(shortIntervalAfterShift.actualWorkedMinutes, 10);
});

test('correction-style recalculation clears stale combined status when facts are removed', () => {
    const payroll = calculateHrClockOutPayroll({
        ...baseRecord,
        status: 'early_leave'
    }, {
        clockIn: '2026-07-17T06:00:00.000Z',
        clockOut: '2026-07-17T15:00:00.000Z',
        recordDate: '2026-07-17',
        settlementMode: 'actual_time'
    });

    assert.equal(payroll.lateMinutes, 0);
    assert.equal(payroll.earlyLeaveMinutes, 0);
    assert.equal(payroll.overtimeMinutes, 0);
    assert.equal(payroll.status, 'present');
});

test('overnight departure facts cross the Kyiv day boundary', () => {
    const payroll = calculateHrClockOutPayroll({
        record_date: '2026-07-17',
        clock_in: '2026-07-17T19:10:00.000Z',
        planned_start: '22:00',
        planned_end: '02:00',
        status: 'late'
    }, {
        clockOut: '2026-07-17T22:30:00.000Z',
        recordDate: '2026-07-17',
        settlementMode: 'scheduled_shift'
    });

    assert.equal(payroll.lateMinutes, 10);
    assert.equal(payroll.earlyLeaveMinutes, 30);
    assert.equal(payroll.overtimeMinutes, 0);
    assert.equal(payroll.totalWorkedMinutes, 240);
});

test('repeated clock-out preserves the first departure and reuses initial plan source', async () => {
    const existing = { ...baseRecord, clock_out: '2026-07-17T14:30:00.000Z' };
    const { db, calls, audits } = createClockOutDb(existing, {
        auditPlanSource: HR_ATTENDANCE_PLAN_SOURCES.PROFESSION_CARD
    });

    const result = await recordAttendanceClockOut(db, {
        staffId: 7,
        recordDate: '2026-07-17',
        now: '2026-07-17T15:30:00.000Z'
    });

    assert.equal(result.record.clock_out, existing.clock_out);
    assert.equal(result.alreadyClockedOut, true);
    assert.equal(result.auditWritten, false);
    assert.equal(result.planSource, 'profession_card');
    assert.equal(result.plan.source, 'profession_card');
    assert.equal(result.record.plan_source, 'profession_card');
    assert.equal(calls.length, 2);
    assert.equal(audits.length, 0);
});

test('clock-out settles the clock-in compensation snapshot without rereading a changed schedule', async () => {
    const compensationSnapshot = {
        schemaVersion: 1,
        state: 'planned',
        legacyBaseOnly: false,
        staffId: 7,
        recordDate: '2026-07-17',
        capturedAt: '2026-07-17T08:00:00.000Z',
        finalizedAt: null,
        planSource: 'hr_shift',
        plan: {
            source: 'hr_shift',
            primaryProfessionKey: 'wardrobe',
            plannedStart: '11:00',
            plannedEnd: '20:00',
            segments: [
                {
                    id: 501,
                    professionKey: 'wardrobe',
                    shiftStart: '11:00',
                    shiftEnd: '11:30',
                    breakMinutes: 0,
                    plannedMinutes: 30,
                    additionalRoles: [],
                    additionalProfessionKeys: []
                },
                {
                    id: 502,
                    professionKey: 'wardrobe',
                    shiftStart: '11:30',
                    shiftEnd: '20:00',
                    breakMinutes: 0,
                    plannedMinutes: 510,
                    additionalRoles: [{
                        professionKey: 'hallkeeper',
                        compensationMode: 'paid_hourly',
                        payMultiplier: 1,
                        policyVersion: 'simultaneous-profession-pay-v1'
                    }],
                    additionalProfessionKeys: ['hallkeeper']
                }
            ]
        },
        physicalAllocation: null,
        compensationAllocations: [
            {
                allocationType: 'base',
                segmentId: 501,
                segmentIndex: 0,
                professionKey: 'wardrobe',
                plannedMinutes: 30,
                actualMinutes: 0,
                compensationMode: 'base',
                payMultiplier: 1,
                rate: null,
                rateUnit: null,
                rateSource: 'base_payroll_contract',
                policyVersion: null,
                overtimeMinutes: 0
            },
            {
                allocationType: 'base',
                segmentId: 502,
                segmentIndex: 1,
                professionKey: 'wardrobe',
                plannedMinutes: 510,
                actualMinutes: 0,
                compensationMode: 'base',
                payMultiplier: 1,
                rate: null,
                rateUnit: null,
                rateSource: 'base_payroll_contract',
                policyVersion: null,
                overtimeMinutes: 0
            },
            {
                allocationType: 'simultaneous_additional',
                segmentId: 502,
                segmentIndex: 1,
                professionKey: 'hallkeeper',
                plannedMinutes: 510,
                actualMinutes: 0,
                compensationMode: 'paid_hourly',
                payMultiplier: 1,
                rate: 180,
                rateUnit: 'hour',
                rateSource: 'staff_profession_rates.hourly_rate',
                policyVersion: 'simultaneous-profession-pay-v1',
                overtimeMinutes: 0
            }
        ],
        totals: {
            physicalMinutes: 0,
            baseMinutes: 0,
            simultaneousAdditionalMinutes: 0,
            compensationMinutes: 0
        },
        issues: [],
        manualReview: false
    };
    const existing = {
        ...baseRecord,
        clock_in: '2026-07-17T08:00:00.000Z',
        planned_start: '11:00',
        planned_end: '20:00',
        compensation_snapshot: compensationSnapshot
    };
    const { db, calls } = createClockOutDb(existing);

    const result = await recordAttendanceClockOut(db, {
        staffId: 7,
        recordDate: '2026-07-17',
        now: '2026-07-17T17:00:00.000Z',
        settlementMode: 'actual_time'
    });

    assert.equal(calls.some(call => call.text.includes('FROM hr_shifts hs')), false);
    assert.equal(result.record.total_worked_minutes, 540);
    assert.equal(result.record.compensation_snapshot.totals.physicalMinutes, 540);
    assert.equal(result.record.compensation_snapshot.totals.baseMinutes, 540);
    assert.equal(result.record.compensation_snapshot.totals.simultaneousAdditionalMinutes, 510);
    assert.equal(
        result.record.compensation_snapshot.compensationAllocations
            .find(allocation => allocation.allocationType === 'simultaneous_additional').rate,
        180
    );
});
