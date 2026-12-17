const assert = require('node:assert/strict');
const test = require('node:test');

const { calculateProfessionPay, loadPayrollAttendanceMetrics } = require('../services/payroll');

function staff(overrides = {}) {
    return { id: 7, roleType: 'wardrobe', hourlyRate: 100, rateUnit: 'hour', ...overrides };
}

function metrics(overrides = {}) {
    return {
        physicalMinutes: 270, totalMinutes: 270, allocatedMinutes: 270, plannedMinutes: 270,
        overtimeMinutes: 0, hoursWorked: 4.5, overtimeHours: 0, daysWorked: 1,
        professionAllocations: [], baseProfessionAllocations: [], additionalProfessionAllocations: [],
        overtimeAllocations: [],
        primaryDays: [{ date: '2026-12-10', professionKey: 'wardrobe' }],
        attendanceDays: [{ date: '2026-12-10', allocationSource: 'clock_interval' }],
        allocationIssues: [], payrollBlockingIssues: [],
        reconciliation: { days: [], warnings: [] },
        fixedShareDays: [{
            date: '2026-12-10', professionKey: 'wardrobe', templateId: 11, templateName: 'Вечірня',
            share: 0.5, minutes: 270, mixedWithOtherSegments: false, allocationSource: 'clock_interval'
        }],
        ...overrides
    };
}

const hourlyScheme = { schemeType: 'hourly', config: { hourlyRate: 100, perShiftRate: 600 } };
const dayScheme = { schemeType: 'per_shift', config: { perShiftRate: 600 } };

test('hourly scheme: a 0.5 template day pays half of the DAY rate, not the hours', () => {
    const result = calculateProfessionPay(staff(), hourlyScheme, metrics(), new Map());
    const fixed = result.baseLines.find(item => item.lineType === 'profession_fixed_share');
    assert.ok(fixed);
    assert.equal(fixed.amount, 300);
    assert.equal(fixed.quantity, 0.5);
    assert.equal(fixed.rate, 600);
    assert.equal(fixed.label, 'Вечірня зміна ×0,5: wardrobe');
    assert.equal(fixed.meta.templateId, 11);
    assert.equal(fixed.meta.share, 0.5);
    assert.deepEqual(fixed.meta.dates, ['2026-12-10']);
    assert.equal(result.baseAmount, 300);
});

test('hourly scheme: template minutes are not paid again by the hour', () => {
    // The loader removes fixed-share minutes from professionAllocations; only 2h of other work stay hourly.
    const result = calculateProfessionPay(staff(), hourlyScheme, metrics({
        professionAllocations: [{ professionKey: 'wardrobe', minutes: 120, allocationSources: ['clock_interval'] }]
    }), new Map());
    const hourly = result.baseLines.filter(item => item.lineType === 'profession_hourly');
    assert.equal(hourly.length, 1);
    assert.equal(hourly[0].amount, 200);
    assert.equal(result.baseAmount, 500);
});

test('hourly scheme without a day rate: blocking issue, no silent zero', () => {
    const result = calculateProfessionPay(staff(), { schemeType: 'hourly', config: { hourlyRate: 100 } }, metrics(), new Map());
    assert.equal(result.baseLines.some(item => item.lineType === 'profession_fixed_share'), false);
    assert.ok(result.blockingIssues.some(issue => issue.code === 'PAYROLL_FIXED_SHARE_DAY_RATE_MISSING' && issue.severity === 'error'));
});

test('per-shift scheme: the fixed-share day counts 0.5 day instead of 1', () => {
    const result = calculateProfessionPay(staff({ rateUnit: 'day' }), dayScheme, metrics(), new Map());
    assert.equal(result.baseAmount, 300);
    const days = result.baseLines.reduce((sum, item) => sum + (item.quantity || 0), 0);
    assert.equal(days, 0.5);
    assert.equal(result.baseLines.some(item => item.lineType === 'profession_day'), false);
});

test('per-shift scheme: ordinary day stays one full day and a second ordinary day is untouched', () => {
    const result = calculateProfessionPay(staff({ rateUnit: 'day' }), dayScheme, metrics({
        daysWorked: 2,
        primaryDays: [
            { date: '2026-12-10', professionKey: 'wardrobe' },
            { date: '2026-12-11', professionKey: 'wardrobe' }
        ],
        attendanceDays: [
            { date: '2026-12-10', allocationSource: 'clock_interval' },
            { date: '2026-12-11', allocationSource: 'clock_interval' }
        ]
    }), new Map());
    assert.equal(result.baseAmount, 900);
    const ordinary = result.baseLines.find(item => item.lineType === 'profession_day');
    assert.equal(ordinary.quantity, 1);
    assert.equal(ordinary.amount, 600);
});

test('without fixed-share days the result is the ordinary one', () => {
    const plain = metrics({
        fixedShareDays: [],
        professionAllocations: [{ professionKey: 'wardrobe', minutes: 270, allocationSources: ['clock_interval'] }]
    });
    const result = calculateProfessionPay(staff(), hourlyScheme, plain, new Map());
    assert.equal(result.baseLines.length, 1);
    assert.equal(result.baseLines[0].lineType, 'profession_hourly');
    assert.equal(result.baseAmount, 450);
});

test('mixed day under a per-shift scheme stays a full day with a warning', () => {
    const result = calculateProfessionPay(staff({ rateUnit: 'day' }), dayScheme, metrics({
        fixedShareDays: [{ ...metrics().fixedShareDays[0], mixedWithOtherSegments: true }]
    }), new Map());
    assert.equal(result.baseAmount, 600);
    assert.ok(result.allocationIssues.some(issue => issue.code === 'PAYROLL_FIXED_SHARE_MIXED_DAY'));
});

test('loader: fixed-share segment minutes leave the hourly allocations and become a fixed-share day', async () => {
    const calls = [];
    const db = {
        async query(sql) {
            calls.push(sql);
            if (/FROM hr_shift_segments hss/.test(sql) && /profession_shift_templates/.test(sql)) {
                return { rows: [{ segment_id: 501, shift_template_id: 11, template_name: 'Вечірня', pay_mode: 'fixed_share', pay_share: '0.50' }] };
            }
            if (/FROM hr_time_records/.test(sql)) {
                return { rows: [{
                    id: 1, staff_id: 7, date: '2026-12-10', record_date: '2026-12-10',
                    clock_in: '2026-12-10T13:30:00Z', clock_out: '2026-12-10T18:00:00Z', status: 'present',
                    actual_minutes: 270, allocated_minutes: 270, planned_minutes: 270,
                    compensation_snapshot: {
                        state: 'final',
                        physicalAllocation: {
                            segmentAllocations: [{ segmentId: 501, professionKey: 'wardrobe', plannedMinutes: 270, actualMinutes: 270 }]
                        },
                        compensationAllocations: []
                    }
                }] };
            }
            return { rows: [] };
        }
    };
    const map = await loadPayrollAttendanceMetrics({ from: '2026-12-01', to: '2026-12-31', staffIds: [7] }, db);
    const bucket = map.get(7);
    assert.ok(bucket, 'bucket for staff 7');
    assert.equal(bucket.professionAllocations.length, 0);
    assert.equal(bucket.fixedShareDays.length, 1);
    assert.equal(bucket.fixedShareDays[0].share, 0.5);
    assert.equal(bucket.fixedShareDays[0].templateId, 11);
    assert.equal(bucket.fixedShareDays[0].mixedWithOtherSegments, false);
});
