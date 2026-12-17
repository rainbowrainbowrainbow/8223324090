'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    ShiftTemplateError,
    normalizeShiftTemplatePayload,
    normalizePayShare,
    DEFAULT_PAY_SHARE,
    createProfessionShiftTemplate
} = require('../services/professionShiftTemplates');
const { normalizeHrShiftDayPlan } = require('../services/hrShiftSegments');
const { calculateAttendanceClockIn, HR_ATTENDANCE_PLAN_SOURCES } = require('../services/hrAttendance');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'db/migrations/475_shift_template_fixed_share_pay.sql'), 'utf8');
const code = migration.split(/\r?\n/).filter(line => !line.trim().startsWith('--')).join('\n');

test('Г20: migration 475 carries governance headers and is idempotent', () => {
    for (const header of ['MIGRATION_KIND', 'SAFETY', 'ROLLBACK']) {
        assert.match(migration, new RegExp(`^-- ${header}:`, 'm'));
    }
    assert.doesNotMatch(code, /\bDROP\b/i);
    assert.doesNotMatch(code, /\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
    assert.match(code, /ADD COLUMN IF NOT EXISTS pay_mode/);
    assert.match(code, /ADD COLUMN IF NOT EXISTS pay_share/);
    assert.match(code, /ADD COLUMN IF NOT EXISTS shift_template_id/);
    assert.match(code, /CREATE INDEX IF NOT EXISTS/);
    assert.match(code, /pay_mode\s*=\s*'hourly'/, 'backfill only touches rows that are still hourly');
});

test('Г20: pay share accepts comma decimals and rejects values outside (0, 1]', () => {
    assert.equal(normalizePayShare('0,5'), 0.5);
    assert.equal(normalizePayShare(1), 1);
    assert.equal(normalizePayShare(''), null);
    assert.ok(Number.isNaN(normalizePayShare(0)));
    assert.ok(Number.isNaN(normalizePayShare(1.01)));
    assert.ok(Number.isNaN(normalizePayShare('abc')));
});

test('Г20: template payload defaults to hourly and validates fixed_share', () => {
    const base = { name: 'Вечірня', start: '15:30', end: '20:00' };
    const hourly = normalizeShiftTemplatePayload(base);
    assert.equal(hourly.payMode, 'hourly');
    assert.equal(hourly.payShare, null);
    const half = normalizeShiftTemplatePayload({ ...base, payMode: 'fixed_share' });
    assert.equal(half.payShare, DEFAULT_PAY_SHARE);
    assert.equal(normalizeShiftTemplatePayload({ ...base, payMode: 'fixed_share', payShare: '0,25' }).payShare, 0.25);
    assert.throws(() => normalizeShiftTemplatePayload({ ...base, payMode: 'fixed_share', payShare: 2 }), ShiftTemplateError);
    assert.throws(() => normalizeShiftTemplatePayload({ ...base, payMode: 'bonus' }), ShiftTemplateError);
    // switching back to hourly clears the share
    assert.equal(normalizeShiftTemplatePayload({ payMode: 'hourly' }, { ...half, name: 'Вечірня', start: '15:30', end: '20:00', weekdays: [1], sortOrder: 1, isActive: true }).payShare, null);
});

test('Г20: create stores pay_mode and pay_share', async () => {
    const calls = [];
    const db = { async query(sql, params) { calls.push({ sql, params }); return { rows: [{
        id: 9, profession_key: 'wardrobe', name: 'Вечірня', start_time: '15:30:00', end_time: '20:00:00',
        weekdays: [1, 2, 3, 4, 5, 6, 7], sort_order: 100, is_active: true, pay_mode: 'fixed_share', pay_share: '0.50'
    }] }; } };
    const created = await createProfessionShiftTemplate(db, 'wardrobe',
        { name: 'Вечірня', start: '15:30', end: '20:00', payMode: 'fixed_share', payShare: 0.5 }, 'tester');
    assert.equal(created.payMode, 'fixed_share');
    assert.equal(created.payShare, 0.5);
    const insert = calls.find(call => /INSERT INTO profession_shift_templates/.test(call.sql));
    assert.ok(insert.params.includes('fixed_share'));
    assert.ok(insert.params.includes(0.5));
});

test('Г20: schedule segment accepts an optional positive shiftTemplateId', () => {
    const plan = shiftTemplateId => normalizeHrShiftDayPlan({
        status: 'working', primaryProfessionKey: 'wardrobe',
        segments: [{ professionKey: 'wardrobe', shiftStart: '15:30', shiftEnd: '20:00', ...(shiftTemplateId === undefined ? {} : { shiftTemplateId }) }]
    });
    assert.equal(plan('11').segments[0].shiftTemplateId, 11);
    assert.equal(plan(null).segments[0].shiftTemplateId, null);
    assert.equal(plan(undefined).segments[0].shiftTemplateId, undefined);
    assert.throws(() => plan('x'), error => error.code === 'HR_SHIFT_SEGMENT_TEMPLATE_INVALID');
    assert.throws(() => plan(-3), error => error.code === 'HR_SHIFT_SEGMENT_TEMPLATE_INVALID');
});

test('Г20: lateness is measured from the template segment start (15:30), not a typical-hours fallback', () => {
    // The plan that attendance resolves is the HR shift plan: its plannedStart is the segment envelope start.
    const plan = { source: HR_ATTENDANCE_PLAN_SOURCES.HR_SHIFT, plannedStart: '15:30', plannedEnd: '20:00' };
    const onTime = calculateAttendanceClockIn(plan, '2026-12-10T15:33:00+02:00', '2026-12-10');
    assert.equal(onTime.lateMinutes, 0);
    assert.equal(onTime.plannedStart, '15:30');
    const late = calculateAttendanceClockIn(plan, '2026-12-10T15:50:00+02:00', '2026-12-10');
    assert.equal(late.lateMinutes, 20);
    assert.equal(late.status, 'late');
});
