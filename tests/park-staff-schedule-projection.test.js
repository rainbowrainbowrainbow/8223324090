'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { projectParkStaffSchedulePayload: project } = require('../services/parkStaffScheduleProjection');
const { summarizeHrTodayItems } = require('../services/hrAttendance');

test('Park Today retains attendance counters and cards while excluding birth date, account and payroll details', () => {
    const data = [{ staff_id: 7, staff_name: 'Synthetic Worker', department: 'animators', staff_color: '#abcdef',
        role_type: 'animator', has_photo: false, is_birthday_today: true, birth_date: 'PRIVATE', account_user_id: 'PRIVATE',
        shift: { planned_start: '09:00', planned_end: '17:00', shift_type: 'regular', planned_minutes: 480,
            salary: 'PRIVATE', segments: [{ professionKey: 'animator', shiftStart: '09:00', shiftEnd: '17:00',
                hourlyRate: 'PRIVATE', additionalRoles: [{ professionKey: 'reception', compensationMode: 'paid_hourly', payMultiplier: 1 }] }] },
        record: { id: 10, clock_in: '2026-09-14T06:12:00Z', clock_out: null, status: 'late', late_minutes: 12,
            planned_start: '09:00', planned_end: '17:00', actualMinutes: 60, total_worked_minutes: 60,
            attendance_facts: { lateMinutes: 12, earlyLeaveMinutes: 0, overtimeMinutes: 0, private: 'PRIVATE' },
            plan_warning: { code: 'SYNTHETIC', message: 'Synthetic warning', private: 'PRIVATE' },
            compensation_snapshot: 'PRIVATE', compensation_allocations: ['PRIVATE'], correction_reason: 'PRIVATE' }
    }, { staff_id: 8, staff_name: 'Synthetic Absent', shift: { planned_start: '09:00', planned_end: '17:00' }, record: null },
    { staff_id: 9, staff_name: 'Synthetic Unscheduled', shift: null, record: null }];
    const summary = summarizeHrTodayItems(data);
    const payload = { success: true, date: '2026-09-14', displayGroups: [{ key: 'animators' }], data,
        summary: { ...summary, payroll: 'PRIVATE' }, internal: 'PRIVATE' };
    const before = structuredClone(payload);
    const output = project('hr', '/today', payload);
    assert.equal(output.date, payload.date);
    assert.deepEqual(output.summary, summary);
    assert.deepEqual(summarizeHrTodayItems(output.data), summary);
    assert.equal(output.data[0].is_birthday_today, true);
    assert.equal(output.data[0].record.actualMinutes, 60);
    assert.equal(output.data[0].record.id, 10);
    assert.deepEqual(output.data[0].record.plan_warning, { code: 'SYNTHETIC', message: 'Synthetic warning' });
    assert.equal(output.data[0].shift.segments[0].shiftEnd, '17:00');
    assert.equal(output.data[1].record, null);
    assert.equal(output.data[2].shift, null);
    assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
    assert.equal(JSON.stringify(output).includes('payMultiplier'), false);
    assert.deepEqual(payload, before);
});

test('Park Today preserves departure eligibility and the matching record version', () => {
    const output = project('hr', '/today', { success: true, data: [
        { record: { id: 10, can_cancel_departure: true, record_version: 'closed-today' } },
        { record: { id: 11, can_cancel_departure: false, record_version: 'ineligible' } }
    ] });
    assert.deepEqual(output.data.map(row => row.record), [
        { id: 10, can_cancel_departure: true, record_version: 'closed-today' },
        { id: 11, can_cancel_departure: false, record_version: 'ineligible' }
    ]);
});

test('Park roster preserves schedule grouping and badges without account or contact details', () => {
    const payload = { success: true, data: [{ id: 7, name: 'Synthetic Worker', role_type: 'animator',
        secondary_professions: ['reception'], display_group: 'animators', displayGroups: ['animators', 'reception'],
        schedule_category_memberships: [{ professionKey: 'animator', displayGroup: 'animators', source: 'primary_profession' }],
        is_active: true, has_account: true, has_face_descriptor: true,
        profile_avatar_url: '/uploads/profile-avatars/park-qa.jpg',
        training_readiness: { total: 4, completed: 3, percent: 75, privateDetail: 'PRIVATE' },
        account_user_id: 21, account_username: 'PRIVATE', phone: 'PRIVATE', address: 'PRIVATE', hourly_rate: 1234 }],
    departments: { animators: 'Аніматори' }, displayGroups: [{ key: 'animators' }],
    scheduleCategoryContract: { version: 1 } };
    const before = structuredClone(payload);
    const output = project('staff', '/', payload);
    assert.equal(output.data[0].id, 7);
    assert.equal(output.data[0].has_account, true);
    assert.equal(output.data[0].has_face_descriptor, true);
    assert.equal(output.data[0].profile_avatar_url, payload.data[0].profile_avatar_url);
    assert.deepEqual(output.data[0].secondary_professions, ['reception']);
    assert.deepEqual(output.data[0].schedule_category_memberships, payload.data[0].schedule_category_memberships);
    assert.deepEqual(output.data[0].training_readiness, { total: 4, completed: 3, percent: 75 });
    assert.deepEqual(output.scheduleCategoryContract, payload.scheduleCategoryContract);
    assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
    assert.equal(Object.hasOwn(output.data[0], 'hourly_rate'), false);
    assert.deepEqual(payload, before, 'Projection must not mutate shared source rows');
});

test('Park profession dependency exposes rate presence without rate amounts or unrelated HR inventory', () => {
    const output = project('hr', '/professions', { success: true, data: [{ id: 4, key: 'animator', title: 'Аніматор',
        department: 'animators', color: '#abcdef', is_active: true,
        schedulePlacement: { groupLabel: 'Аніматори', subgroupLabel: 'Аніматори', privateField: 'PRIVATE' },
        people: [{ id: 7, isActive: true,
            assignmentStatus: 'active', admissionStatus: 'approved', explicitRate: 450, fallbackRate: 400,
            storedExplicitRate: 450, ignoredExplicitRate: 450, hourlyRate: 450, rateUnit: 'hour',
            rateSource: 'staff_profession_rates.hourly_rate' }], checklist: ['PRIVATE'] }],
    inventory: { private: 'PRIVATE' }, structureNodes: [{ private: 'PRIVATE' }] });
    assert.deepEqual(output, {
        success: true,
        data: [{ id: 4, key: 'animator', title: 'Аніматор', department: 'animators', color: '#abcdef', is_active: true,
            schedulePlacement: { groupLabel: 'Аніматори', subgroupLabel: 'Аніматори' },
            people: [{ id: 7, isActive: true, assignmentStatus: 'active', admissionStatus: 'approved',
                hasExplicitHourlyRate: true }] }],
        professionCatalogAccess: {
            readOnly: true,
            partial: true,
            businessContext: 'event_genix',
            reason: 'park_schedule_recovery_projection',
            payrollDataAccess: false,
            unsupportedFields: ['staffCount', 'checklist', 'checklistCount', 'workspace']
        }
    });
    assert.equal(JSON.stringify(output).includes('450'), false);
    assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
});

test('Park payroll viewers receive only explicit rate fields needed for schedule planning', () => {
    const output = project('hr', '/professions', { success: true, data: [{ id: 4, key: 'animator', title: 'Аніматор',
        people: [{ id: 7, name: 'PRIVATE', isActive: true, isPrimary: false, assignmentStatus: 'active',
            admissionStatus: 'approved', internshipStatus: 'none', explicitRate: 450, fallbackRate: 400,
            rateUnit: 'hour', rateSource: 'staff_profession_rates.hourly_rate' }] }] }, { includePayroll: true });
    assert.deepEqual(output.data[0].people, [{ id: 7, isActive: true, isPrimary: false,
        assignmentStatus: 'active', admissionStatus: 'approved', internshipStatus: 'none',
        hasExplicitHourlyRate: true, explicitRate: 450, rateUnit: 'hour',
        rateSource: 'staff_profession_rates.hourly_rate' }]);
    assert.equal(output.professionCatalogAccess.payrollDataAccess, true);
    assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
});

test('Park attendance retains factual time and allocation aliases while excluding compensation snapshots', () => {
    const physical = { professionKey: 'animator', shiftStart: '09:00', shiftEnd: '12:00', actualMinutes: 175, workMode: 'freelance',
        hourlyRate: 1234, salary: 5678 };
    const output = project('staff', '/attendance', { success: true, from: '2026-09-13', to: '2026-09-21',
        source: 'hr_time_records+staff_checkins', summary: { total: 1 }, data: [{ staff_id: 7, date: '2026-09-14',
            time_record_id: 33, clock_in: '2026-09-14T06:05:00Z', clock_out: '2026-09-14T09:00:00Z',
            time_status: 'late', late_minutes: 5, plannedMinutes: 180, actual_minutes: 175,
            allocationSource: 'segments', segmentAllocations: [physical], segment_allocations: [physical],
            allocationIssues: [{ code: 'GAP', message: 'Synthetic gap', privateDetail: 'PRIVATE' }],
            compensation_snapshot: { rates: 'PRIVATE' }, compensationSnapshot: { totals: 'PRIVATE' },
            compensationAllocations: ['PRIVATE'], compensation_allocations: ['PRIVATE'], notes: 'PRIVATE',
            corrected_by: 'PRIVATE', correction_reason: 'PRIVATE' }] });
    assert.equal(output.data[0].clock_in, '2026-09-14T06:05:00Z');
    assert.equal(output.data[0].time_status, 'late');
    assert.equal(output.data[0].actual_minutes, 175);
    assert.deepEqual(output.data[0].segmentAllocations, [{ professionKey: 'animator', shiftStart: '09:00',
        shiftEnd: '12:00', actualMinutes: 175, workMode: 'freelance' }]);
    assert.deepEqual(output.data[0].segment_allocations, output.data[0].segmentAllocations);
    assert.deepEqual(output.data[0].allocationIssues, [{ code: 'GAP', message: 'Synthetic gap' }]);
    assert.deepEqual(output.summary, { total: 1 });
    assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
});

test('Park schedule keeps dates, versions, ordered segments and paid-role round-trip fields without rate amounts', () => {
    const output = project('staff', '/schedule/', { success: true, data: [{ id: 91, staff_id: 7, date: '2026-09-14',
        status: 'working', shift_start: '22:00', shift_end: '02:00', primaryProfessionKey: 'animator',
        planned_minutes: 240, planUpdatedAt: '2026-09-14T09:00:00.123456Z', original_staff_name: 'Synthetic Original',
        replacement_reason: 'Synthetic replacement', hourly_rate: 1234, segments: [{ id: 12, professionKey: 'animator',
            shiftStart: '22:00', shiftEnd: '02:00', breakMinutes: 0, additionalProfessionKeys: ['reception'],
            paidAdditionalProfessionKeys: ['reception'], estimatedSalary: 9876, additionalRoles: [{ professionKey: 'reception',
                compensationMode: 'paid_hourly', payMultiplier: 2, intervalStart: '23:00', intervalEnd: '01:00',
                policyVersion: 'v1', hourlyRate: 1234 }] }] }] });
    const row = output.data[0];
    assert.equal(row.date, '2026-09-14');
    assert.equal(row.shift_end, '02:00');
    assert.equal(row.planned_minutes, 240);
    assert.equal(row.planUpdatedAt, '2026-09-14T09:00:00.123456Z');
    assert.equal(row.original_staff_name, 'Synthetic Original');
    assert.deepEqual(row.segments[0].additionalRoles, [{ professionKey: 'reception', compensationMode: 'paid_hourly',
        payMultiplier: 2, intervalStart: '23:00', intervalEnd: '01:00', policyVersion: 'v1' }]);
    assert.deepEqual(row.segments[0].paidAdditionalProfessionKeys, ['reception']);
    assert.equal(Object.hasOwn(row, 'hourly_rate'), false);
    assert.equal(Object.hasOwn(row.segments[0], 'estimatedSalary'), false);
});

test('Park schedule round-trips freelance block identity without agreed rate or estimate', () => {
    const output = project('staff', '/schedule', { success: true, data: [{
        staff_id: 7,
        segments: [
            { id: 11, workMode: 'regular' },
            { id: 12, workMode: 'freelance', rate: '123.00', estimatedAmount: 369 }
        ]
    }] });
    assert.deepEqual(output.data[0].segments, [
        { id: 11, workMode: 'regular' }, { id: 12, workMode: 'freelance' }
    ]);
});

test('Park shift preferences and successful mutations expose only scheduling response fields', () => {
    const preferencePayload = { success: true, staffId: 7, allowedProfessions: ['animator'], count: 1,
        ensuredFallbackCount: 0, data: [{ id: 11, staff_id: 7, profession_key: 'animator', day_type: 'weekday',
            start_time: '10:00', end_time: '18:00', is_active: true, privateField: 'PRIVATE' }] };
    for (const method of ['GET', 'PUT']) {
        const output = project('staff', '/7/shift-preferences', preferencePayload, { method });
        assert.equal(output.data[0].start_time, '10:00');
        assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
    }
    const mutation = project('staff', '/schedule', { success: true, data: {
        staff_id: 7, date: '2026-09-14', status: 'working', note: 'Updated', planUpdatedAt: 'v2',
        privateField: 'PRIVATE', segments: [{ professionKey: 'animator', shiftStart: '10:00', shiftEnd: '18:00',
            additionalRoles: [{ professionKey: 'reception', compensationMode: 'paid_hourly', payMultiplier: 1.5,
                intervalStart: '11:00', intervalEnd: '13:00', hourlyRate: 999 }] }]
    } }, { method: 'PUT' });
    assert.equal(mutation.data.note, 'Updated');
    assert.equal(mutation.data.planUpdatedAt, 'v2');
    assert.equal(mutation.data.segments[0].additionalRoles[0].payMultiplier, 1.5);
    assert.equal(JSON.stringify(mutation).includes('PRIVATE'), false);
    assert.equal(JSON.stringify(mutation).includes('hourlyRate'), false);
    assert.deepEqual(project('staff', '/schedule', { success: true, data: null }, { method: 'PUT' }),
        { success: true, data: null });
});

test('Park history projects object and JSON audit details and hides compensation change records and IPs', () => {
    const details = { source: 'staff.schedule', date: '2026-09-14', staffId: 7, secretMetadata: 'PRIVATE',
        before: { shiftStart: '09:00', hourly_rate: 1234 }, after: { shiftStart: '10:00', salary: 5678 },
        changes: { shiftStart: { from: '09:00', to: '10:00' }, salary: { from: 1234, to: 5678 },
            segmentAdditionalRoleCompensation: { from: ['PRIVATE'], to: ['PRIVATE'] },
            dayPlan: { from: null, to: { primaryProfessionKey: 'animator', salary: 5678, segments: [{ professionKey: 'animator',
                shiftStart: '10:00', shiftEnd: '18:00', hourlyRate: 1234 }] } } } };
    for (const representation of [details, JSON.stringify(details)]) {
        const output = project('staff', '/schedule/history/7/2026-09-14', { success: true, data: [{ id: 4,
            action: 'staff_schedule_update', staff_id: 7, performed_by: 'Synthetic Manager',
            created_at: '2026-09-14T08:00:00Z', ip_address: 'PRIVATE', details: representation }] });
        assert.equal(output.data[0].performed_by, 'Synthetic Manager');
        assert.deepEqual(output.data[0].details.changes.shiftStart, { from: '09:00', to: '10:00' });
        assert.deepEqual(output.data[0].details.changes.dayPlan.to.segments,
            [{ professionKey: 'animator', shiftStart: '10:00', shiftEnd: '18:00' }]);
        assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
        assert.equal(JSON.stringify(output).includes('salary'), false);
        assert.equal(JSON.stringify(output).includes('hourly'), false);
    }
});

test('Park recovery preserves empty and error responses, supports static metadata and denies unknown projections', () => {
    for (const [router, path] of [['staff', '/'], ['staff', '/schedule'], ['staff', '/attendance']]) {
        assert.deepEqual(project(router, path, { success: true, data: [] }), { success: true, data: [] });
    }
    assert.deepEqual(project('hr', '/professions', { success: true, data: [] }), {
        success: true,
        data: [],
        professionCatalogAccess: {
            readOnly: true,
            partial: true,
            businessContext: 'event_genix',
            reason: 'park_schedule_recovery_projection',
            payrollDataAccess: false,
            unsupportedFields: ['staffCount', 'checklist', 'checklistCount', 'workspace']
        }
    });
    const error = { success: false, code: 'SYNTHETIC_READ_ERROR', error: 'Unable to read' };
    assert.equal(project('staff', '/schedule', error), error);
    const stale = project('staff', '/schedule/history/7/2026-09-14', { success: true, data: [{ details: {
        outcome: 'rejected', code: 'HR_SHIFT_PLAN_STALE', changes: {} } }] });
    assert.equal(stale.data[0].details.code, 'HR_SHIFT_PLAN_STALE');
    assert.deepEqual(project('staff', '/schedule/hours', { success: true, data: { 7: { name: 'Synthetic Worker',
        totalHours: 4, workingDays: 1, hourlyRate: 1234 } } }).data,
    { 7: { name: 'Synthetic Worker', totalHours: 4, workingDays: 1 } });
    assert.deepEqual(project('staff', '/departments', { success: true, data: { animators: 'Аніматори' } }).data,
        { animators: 'Аніматори' });
    assert.throws(() => project('staff', '/payroll', { success: true, data: [] }), /Unknown Park schedule/);
    assert.throws(() => project('hr', '/staff', { success: true, data: [] }), /Unknown Park schedule/);
});

test('Park schedule keeps the shift templates and typical plans the cell dialog needs (Г13, Г24)', () => {
    const output = project('staff', '/schedule', { success: true, data: [],
        typicalPlans: { 7: { professionKey: 'animator', weekday: { startTime: '10:00', endTime: '18:00', privateField: 'PRIVATE' },
            weekend: { startTime: '09:00', endTime: '20:00' } } },
        shiftTemplates: { wardrobe: [{ id: null, professionKey: 'wardrobe', name: 'Вечірня', start: '15:30', end: '20:00',
            weekdays: [1, 2, 3, 4, 5, 6, 7], sortOrder: 10, isActive: true, isDefault: true,
            payMode: 'fixed_share', payShare: 0.5, createdBy: 'PRIVATE' }] } });
    assert.deepEqual(output.typicalPlans, { 7: { professionKey: 'animator',
        weekday: { startTime: '10:00', endTime: '18:00' }, weekend: { startTime: '09:00', endTime: '20:00' } } });
    assert.deepEqual(output.shiftTemplates.wardrobe[0], { id: null, professionKey: 'wardrobe', name: 'Вечірня',
        start: '15:30', end: '20:00', weekdays: [1, 2, 3, 4, 5, 6, 7], sortOrder: 10, isActive: true, isDefault: true,
        payMode: 'fixed_share', payShare: 0.5 });
    assert.equal(JSON.stringify(output).includes('PRIVATE'), false);
    const bare = project('staff', '/schedule', { success: true, data: [] });
    assert.equal(Object.hasOwn(bare, 'typicalPlans'), false);
    assert.equal(Object.hasOwn(bare, 'shiftTemplates'), false);
});

test('Г20: Park schedule keeps the segment template link so an unchanged resave stays a fixed share', () => {
    const output = project('staff', '/schedule', { success: true, data: [{
        staff_id: 7, segments: [{ id: 11, professionKey: 'wardrobe', shiftStart: '15:30', shiftEnd: '20:00', shiftTemplateId: 41 }]
    }] });
    assert.equal(output.data[0].segments[0].shiftTemplateId, 41);
});
