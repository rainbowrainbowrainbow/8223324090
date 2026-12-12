'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(repoRoot, ...parts), 'utf8');

const hrRoute = read('routes', 'hr.js');
const staffRoute = read('routes', 'staff.js');
const service = read('services', 'hrShiftSegments.js');
const staffScheduleMutations = read('services', 'staffScheduleMutations.js');
const reconciliationService = read('services', 'hrShiftReconciliation.js');
const authRoute = read('routes', 'auth.js');
const centerRoute = read('routes', 'center.js');
// Dashboard schedule widgets build their segment payload in services/dashboardPeople.js.
const dashboardRoute = read('services', 'dashboardPeople.js');
const attendanceService = read('services', 'hrAttendance.js');
const staffPage = read('js', 'staff-page.js');

function sourceSlice(source, startNeedle, endNeedle) {
    const start = source.indexOf(startNeedle);
    const end = source.indexOf(endNeedle, start + startNeedle.length);
    assert.ok(start >= 0 && end > start, `source slice ${startNeedle} -> ${endNeedle}`);
    return source.slice(start, end);
}

test('HR and Staff routes delegate canonical HR-shift writes to the shared service', () => {
    for (const route of [hrRoute]) {
        assert.match(route, /require\('\.\.\/services\/hrShiftSegments'\)/);
        assert.match(route, /saveHrShiftDayPlan\(client/);
        assert.match(route, /hrShiftPlanErrorPayload/);
        assert.doesNotMatch(route, /INSERT INTO hr_shifts/);
        assert.doesNotMatch(route, /DELETE FROM hr_shift_segments/);
    }

    assert.match(staffRoute, /require\('\.\.\/services\/staffScheduleMutations'\)/);
    assert.match(staffScheduleMutations, /require\('\.\/hrShiftSegments'\)/);
    assert.match(staffScheduleMutations, /saveHrShiftDayPlan\(client/);
    assert.doesNotMatch(staffScheduleMutations, /client\.query\('BEGIN'\)|client\.query\('COMMIT'\)/);

    assert.match(service, /SELECT \* FROM hr_shifts WHERE id = \$1 FOR UPDATE/);
    assert.match(service, /DELETE FROM hr_shift_segments WHERE hr_shift_id = \$1/);
    assert.match(service, /INSERT INTO hr_shift_segments/);
    assert.match(service, /INSERT INTO hr_shift_segment_roles/);
});

test('all multi-write route flows retain explicit transaction ownership', () => {
    assert.match(hrRoute, /router\.post\('\/shifts'[^]*?await client\.query\('BEGIN'\)[^]*?saveHrShiftDayPlan\(client[^]*?await client\.query\('COMMIT'\)/);
    assert.match(hrRoute, /router\.put\('\/shifts\/:id'[^]*?await client\.query\('BEGIN'\)[^]*?saveHrShiftDayPlan\(client[^]*?await client\.query\('COMMIT'\)/);
    assert.match(staffRoute, /router\.put\('\/schedule'[^]*?await client\.query\('BEGIN'\)[^]*?mutateStaffScheduleEntry\(client[^]*?await client\.query\('COMMIT'\)/);
    assert.match(staffRoute, /router\.post\('\/schedule\/bulk'[^]*?await client\.query\('BEGIN'\)[^]*?mutateStaffScheduleEntry\(client[^]*?await client\.query\('COMMIT'\)/);
});

test('HR shift GET is read-only and legacy reconciliation is explicit', () => {
    const getBlock = hrRoute.match(/router\.get\('\/shifts'[^]*?\n\}\);/)?.[0] || '';
    assert.doesNotMatch(getBlock, /backfill|reconcil(?:e|iation)/i);
    assert.doesNotMatch(getBlock, /\b(?:INSERT|UPDATE|DELETE)\b/i);
    assert.match(reconciliationService, /options\.dryRun !== false/);
    assert.match(reconciliationService, /candidateCount/);
    assert.match(reconciliationService, /errorCount/);
    assert.match(reconciliationService, /hs\.id IS NULL/);
    assert.match(reconciliationService, /HR_SHIFT_RECONCILIATION_HAS_ERRORS/);
});

test('HR shift mutations persist required audit before commit and broadcast only after commit', () => {
    const flows = [
        ["router.post('/shifts'", "// PUT /api/hr/shifts/:id", 'shift_create'],
        ["router.put('/shifts/:id'", "// DELETE /api/hr/shifts/:id", 'shift_update'],
        ["router.delete('/shifts/:id'", "// POST /api/hr/shifts/:id/replace", 'shift_delete'],
        ["router.post('/shifts/:id/replace'", "// POST /api/hr/shifts/bulk", 'shift_replace'],
        ["router.post('/shifts/bulk'", "// POST /api/hr/shifts/copy-week", 'shift_bulk'],
        ["router.post('/shifts/copy-week'", '// CLOCK IN / CLOCK OUT', 'shift_copy_week']
    ];
    for (const [start, end, action] of flows) {
        const block = sourceSlice(hrRoute, start, end);
        const auditIndex = block.indexOf(`'${action}'`);
        const commitIndex = block.indexOf("await client.query('COMMIT')", auditIndex);
        const broadcastIndex = block.indexOf('broadcastRosterDates', commitIndex);
        assert.ok(auditIndex >= 0, `${action} audit exists`);
        assert.ok(commitIndex > auditIndex, `${action} audit precedes commit`);
        assert.match(block.slice(auditIndex, commitIndex), /req\.ip,\s*client/);
        assert.ok(broadcastIndex > commitIndex, `${action} broadcast follows commit`);
        assert.match(block, /catch \([^)]*\)[^]*?ROLLBACK/);
        assert.match(block, /sendHrMutationFailure/);
    }
    assert.match(hrRoute, /async function auditLog\([^)]*db = null\)/);
    assert.match(hrRoute, /if \(db\)[^]*?HR_AUDIT_WRITE_FAILED[^]*?throw auditError/);
});

test('read and copy flows preserve ordered segments and simultaneous roles', () => {
    assert.match(hrRoute, /hydrateHrShiftDayPlans\(db, rows\)/);
    assert.match(staffRoute, /attachScheduleDayPlans\(result\.rows\)/);
    assert.match(staffRoute, /additionalProfessionKeys: \[\.\.\.\(segment\.additionalProfessionKeys \|\| \[\]\)\]/);
    assert.match(staffRoute, /paidAdditionalProfessionKeys: \[\.\.\.\(segment\.paidAdditionalProfessionKeys \|\| \[\]\)\]/);
    assert.match(staffRoute, /additionalRoles: \(segment\.additionalRoles \|\| \[\]\)\.map/);
    assert.match(hrRoute, /function publicHrShiftSegment[^]*?paidAdditionalProfessionKeys/);
    assert.match(hrRoute, /payload: dayPlanPayload\(loaded\.plan/);
    assert.match(staffRoute, /const sourcePlanPayload = copyableDayPlanPayload\(loadedSourcePlan\)/);
    assert.match(service, /to_jsonb\(hs\) AS shift_row/);
    assert.match(service, /ORDER BY hs\.id, hss\.sort_order, hss\.id/);
    assert.match(staffRoute, /router\.get\('\/schedule\/hours'[^]*?attachScheduleDayPlans\(result\.rows\)[^]*?row\.plannedMinutes/);
});

test('Staff schedule GET aggregates segments without multiplying parent rows and exposes compatibility aliases', () => {
    assert.match(staffRoute, /router\.get\('\/schedule'[^]*?jsonb_build_object\([^]*?AS hr_segments/);
    assert.match(staffRoute, /SELECT jsonb_agg\(hssr\.profession_key ORDER BY hssr\.profession_key\)/);
    assert.match(staffRoute, /ORDER BY hss\.sort_order, hss\.id/);
    assert.match(staffRoute, /function planFromAggregatedScheduleRow/);
    assert.match(staffRoute, /primary_profession_key: primaryProfessionKey/);
    assert.match(staffRoute, /profession_keys: professionKeys/);
    assert.match(staffRoute, /planned_minutes: plannedMinutes/);
    assert.match(staffRoute, /shift_start: plannedStart/);
    assert.match(staffRoute, /shift_end: plannedEnd/);
    assert.match(staffRoute, /planUpdatedAt/);
    assert.match(staffRoute, /hrShiftUpdatedAt/);
});

test('segment API consumers preserve explicit compensation metadata and compatibility keys', () => {
    for (const source of [authRoute, centerRoute, dashboardRoute, staffRoute]) {
        assert.match(source, /'additionalRoles'/);
        assert.match(source, /'compensationMode'/);
        assert.match(source, /'payMultiplier'/);
        assert.match(source, /'policyVersion'/);
        assert.match(source, /'additionalProfessionKeys'/);
    }
    assert.match(attendanceService, /additionalRoles: additionalRoles\.map/);
    assert.match(staffScheduleMutations, /segmentAdditionalRoleCompensation/);
    assert.match(staffPage, /data-compensation-mode=/);
    assert.match(staffPage, /data-pay-multiplier=/);
    assert.match(staffPage, /data-policy-version=/);
    assert.match(staffPage, /additionalRoles: checkedRoles\.map/);
});

test('single save, reload, bulk and copy-week share the paid-role compatibility contract', () => {
    const singleSave = sourceSlice(
        staffRoute,
        "router.put('/schedule'",
        '// GET /api/staff/schedule/history/:staffId/:date'
    );
    const reload = sourceSlice(
        staffRoute,
        "router.get('/schedule'",
        '// POST /api/staff/schedule/export-xlsx'
    );
    const bulk = sourceSlice(
        staffRoute,
        "router.post('/schedule/bulk'",
        "router.post('/schedule/copy-week'"
    );
    const copyWeek = sourceSlice(
        staffRoute,
        "router.post('/schedule/copy-week'",
        "router.get('/schedule/hours'"
    );

    assert.match(singleSave, /mutateStaffScheduleEntry\(client, \{[^]*?\.\.\.req\.body/);
    assert.match(singleSave, /scheduleEntryWithDayPlan\(/);
    assert.match(reload, /attachScheduleDayPlans\(result\.rows\)/);
    assert.match(bulk, /mutateStaffScheduleEntry\(client, \{[^]*?\.\.\.e/);
    assert.match(copyWeek, /copyableDayPlanPayload\(loadedSourcePlan\)/);
    assert.match(bulk, /dayPlanHasPaidAdditionalRoles/);
    assert.match(staffRoute, /segment\.paidAdditionalProfessionKeys \|\| segment\.paid_additional_profession_keys/);
    assert.match(staffScheduleMutations, /segment\.paidAdditionalProfessionKeys \|\| segment\.paid_additional_profession_keys/);
    assert.match(service, /paidAdditionalProfessionKeys/);
    assert.match(service, /HR_SHIFT_PAID_ROLE_COMPATIBILITY_SUBSET_INVALID/);
    assert.match(service, /HR_SHIFT_ADDITIONAL_ROLE_COMPATIBILITY_CONFLICT/);
});

test('downstream schedule consumers distinguish physical segments from simultaneous role time', () => {
    for (const source of [authRoute, centerRoute, dashboardRoute]) {
        assert.match(source, /'countsAsPhysicalTime', false/);
        assert.match(source, /'countsAsPhysicalTime', true/);
        assert.match(source, /'physicalTimeSource', 'segment'/);
    }
    assert.match(staffRoute, /countsAsPhysicalTime: false/);
    assert.match(staffRoute, /countsAsPhysicalTime: true/);
    assert.match(staffRoute, /physicalTimeSource: 'segment'/);
    assert.match(hrRoute, /countsAsPhysicalTime: false/);
    assert.match(hrRoute, /countsAsPhysicalTime: true/);
    assert.match(hrRoute, /physicalTimeSource: 'segment'/);
    assert.match(service, /paid_role_assigned/);
    assert.match(service, /paid_role_removed/);
});

test('single-save routes enforce optimistic plan versions while bulk and copy use fresh locked state', () => {
    assert.match(service, /assertExpectedHrShiftPlanUpdatedAt\(currentShift, input, options\)/);
    assert.match(service, /HR_SHIFT_PLAN_STALE/);
    assert.match(service, /HR_SHIFT_PLAN_VERSION_REQUIRED/);
    assert.match(staffRoute, /router\.put\('\/schedule'[^]*?requireExpectedUpdatedAt: true/);
    assert.match(hrRoute, /router\.put\('\/shifts\/:id'[^]*?requireExpectedUpdatedAt: true/);
    assert.match(staffRoute, /router\.post\('\/schedule\/bulk'[^]*?requireExpectedUpdatedAt: false/);
    assert.match(staffRoute, /router\.post\('\/schedule\/copy-week'[^]*?requireExpectedUpdatedAt: false/);
    assert.match(staffRoute, /router\.post\('\/schedule\/bulk'[^]*?ignoreExpectedUpdatedAt: true/);
    assert.match(hrRoute, /router\.post\('\/shifts\/copy-week'[^]*?ignoreExpectedUpdatedAt: true/);
    assert.match(staffScheduleMutations, /staff_schedule_stale_rejected/);
    assert.match(staffScheduleMutations, /outcome: 'rejected'/);
    assert.match(staffScheduleMutations, /changes: \{\}/);
});

test('legacy plan fields cannot mutate an existing multi-segment day through Staff or HR APIs', () => {
    assert.match(service, /if \(rows\.length > 1\)/);
    assert.match(service, /HR_SHIFT_SEGMENTS_REQUIRED/);
    assert.match(service, /409/);
    assert.match(staffRoute, /if \(isHrShiftPlanError\(err\)\)[^]*?hrShiftPlanErrorPayload\(err\)/);
    assert.match(hrRoute, /if \(isHrShiftPlanError\(err\)\)[^]*?sendHrShiftPlanError\(res, err/);
});

test('replacement validates every plan profession before moving the parent shift', () => {
    assert.match(hrRoute, /validateHrShiftDayPlanProfessions\(client, replacementStaffId, loaded\.plan\)/);
    assert.match(staffRoute, /validateHrShiftDayPlanProfessions\(client, replacementStaffId, sourcePlan\.plan\)/);
    assert.match(staffRoute, /validateHrShiftDayPlanProfessions\(client, originalStaffId, currentPlan\.plan\)/);
});

test('non-working HR plans remain persisted in the legacy staff schedule', () => {
    assert.match(hrRoute, /async function mirrorHrDayPlanToStaffSchedule/);
    assert.match(hrRoute, /\['dayoff', 'vacation', 'sick'\]\.includes\(status\)/);
    assert.match(hrRoute, /VALUES \(\$1, \$2, NULL, NULL, \$3, \$4, NULL\)/);
    assert.match(hrRoute, /router\.post\('\/shifts'[^]*?mirrorHrDayPlanToStaffSchedule\(/);
    assert.match(hrRoute, /router\.put\('\/shifts\/:id'[^]*?mirrorHrDayPlanToStaffSchedule\(/);
});

test('Staff schedule audit includes normalized segment-plan changes', () => {
    assert.match(staffScheduleMutations, /function normalizeScheduleAuditPlan/);
    assert.match(staffScheduleMutations, /changes\.dayPlan = \{ from: beforePlan, to: afterPlan \}/);
    assert.match(staffScheduleMutations, /function schedulePlanAuditChanges/);
    assert.match(staffScheduleMutations, /'segmentTimes'/);
    assert.match(staffScheduleMutations, /'segmentProfessions'/);
    assert.match(staffScheduleMutations, /'segmentAdditionalRoles'/);
    assert.match(staffScheduleMutations, /'segmentBreaks'/);
    assert.match(staffScheduleMutations, /beforePlan: previousPlan\?\.plan \|\| null/);
    assert.match(staffScheduleMutations, /afterPlan: clearEmpty \? null : hrSync\.plan/);
    assert.match(staffRoute, /staff_schedule_replacement_removed'[^]*?beforePlan: sourcePlan\.plan[^]*?afterPlan: null/);
    assert.match(staffRoute, /staff_schedule_replacement_set'[^]*?beforePlan: null[^]*?afterPlan: sourcePlan\.plan/);
    assert.match(hrRoute, /before_plan: auditHrDayPlan\(lockedCurrent\.plan\)/);
    assert.match(hrRoute, /shift_bulk'[^]*?entries: auditEntries/);
    assert.match(hrRoute, /shift_copy_week'[^]*?entries: auditEntries/);
});

test('schedule Telegram notifications render all segment blocks in one message', () => {
    assert.match(staffRoute, /function scheduleNotificationBlocks/);
    assert.match(staffRoute, /segment\.shiftStart[^]*?segment\.shiftEnd[^]*?segment\.professionKey/);
    assert.match(staffRoute, /additionalProfessionKeys/);
    assert.match(staffRoute, /const timeInfo = blocks\.length \? `\\n⏱ \$\{blocks\.join\('\\n⏱ '\)\}` : ''/);
    assert.match(staffRoute, /notifyScheduleChange\(staffId, date,[^]*?mutation\.plan\)/);
    assert.match(staffRoute, /notifyBulkScheduleChange\(affectedStaff, count, notificationChanges\)/);
});

test('schedule writers acquire staff locks in stable order before parent and mirror rows', () => {
    assert.match(staffScheduleMutations, /WHERE id = ANY\(\$1::int\[\]\)[^]*?ORDER BY id[^]*?FOR UPDATE/);
    assert.match(hrRoute, /lockScheduleStaffRows,[^]*?require\('\.\.\/services\/staffScheduleMutations'\)/);
    const bulk = staffRoute.slice(staffRoute.indexOf('const orderedEntries ='), staffRoute.indexOf('for (const e of orderedEntries)'));
    assert.match(bulk, /loadLockedTeamScheduleScope\(client, req\.user, bulkStaffIds\)[^]*?lockScheduleStaffRows\(client, bulkStaffIds\)[^]*?loadHrShiftDayPlansForStaffDates[^]*?loadScheduleEntriesForUpdate/);
    assert.match(hrRoute, /lockScheduleStaffRows\(client, orderedStaffIds\)/);
    assert.match(hrRoute, /router\.delete\('\/shifts\/:id'[^]*?SELECT \* FROM hr_shifts WHERE id = \$1[^]*?lockScheduleStaffRows[^]*?SELECT \* FROM hr_shifts WHERE id = \$1 FOR UPDATE/);
    assert.match(staffScheduleMutations, /syncHrShiftFromScheduleEntry\(client[^]*?loadScheduleEntryForUpdate\(client, staffId, date\)/);
});

test('replacement and direct HR mutation routes reject stale owner snapshots', () => {
    assert.match(staffRoute, /function lockAuthorizedScheduleTargets\([^]*?lockScheduleStaffRows\(client, staffIds\)[^]*?loadLockedTeamScheduleScope\(client, req\.user, staffIds\)/);
    assert.match(staffRoute, /router\.post\('\/schedule\/:id\/replace'[^]*?lockAuthorizedScheduleTargets[^]*?const freshScheduleResult = await client\.query[^]*?loadHrShiftDayPlan\(client[^]*?FOR UPDATE/);
    assert.match(staffRoute, /router\.post\('\/schedule\/:id\/replacement-clear'[^]*?lockAuthorizedScheduleTargets[^]*?const freshScheduleResult = await client\.query[^]*?currentPlan\.shift\.original_staff_id[^]*?FOR UPDATE/);
    // AC-05: legacy shift/leave writes resolve the shared schedule scope and check each target staff.
    assert.match(hrRoute, /async function canWriteHrScheduleRequest[^]*?await loadStaffScheduleScope\(pool, req\.user\)[^]*?canWriteScheduleTargets\(scope, ids\)/);
    assert.match(hrRoute, /async function requireHrCapabilityContract[^]*?legacyScheduleWrite[^]*?canWriteHrScheduleRequest\(req, routePath\)[^]*?HR_SCHEDULE_SCOPE_DENIED/);
    assert.match(hrRoute, /router\.put\('\/shifts\/:id'[^]*?validateShiftWriteStaff[^]*?loadHrShiftDayPlan\(client, \{ hrShiftId: req\.params\.id \}, \{ forUpdate: true \}\)[^]*?lockedCurrent\.shift\.staff_id[^]*?observedShift\.staff_id/);
    assert.match(hrRoute, /router\.delete\('\/shifts\/:id'[^]*?lockScheduleStaffRows[^]*?FOR UPDATE[^]*?existing\.rows\[0\]\.staff_id[^]*?observed\.rows\[0\]\.staff_id/);
});

test('copy-week write paths refresh source rows after ordered staff locks', () => {
    assert.match(hrRoute, /router\.post\('\/shifts\/copy-week'[^]*?lockScheduleStaffRows\(client, sourceStaffIds\)[^]*?const freshSource = await client\.query[^]*?lockedStaffIds[^]*?freshSource\.rows\.some[^]*?hydrateHrShiftDayPlans\(client, freshSourceRows\)/);
    assert.match(staffRoute, /router\.post\('\/schedule\/copy-week'[^]*?lockScheduleStaffRows\(client, sourceStaffIds\)[^]*?const freshSource = await client\.query[^]*?lockedStaffIds[^]*?freshSource\.rows\.some[^]*?for \(const row of freshSourceRows\)/);
});

test('UI copy-week rejects mirror or canonical target conflicts after locking source staff', () => {
    const copyWeek = staffRoute.slice(
        staffRoute.indexOf("router.post('/schedule/copy-week'"),
        staffRoute.indexOf("router.get('/schedule/hours'")
    );
    assert.match(copyWeek, /rejectConflicts = req\.body\.rejectConflicts === true/);
    assert.match(copyWeek, /SELECT staff_id, date::text AS target_date[\s\S]*UNION[\s\S]*SELECT staff_id, shift_date::text AS target_date[\s\S]*FROM hr_shifts/);
    assert.equal((copyWeek.match(/date >= \$1::text AND date <= \$2::text/g) || []).length, 2);
    assert.equal((copyWeek.match(/shift_date >= \$1::date AND shift_date <= \$2::date/g) || []).length, 2);
    assert.match(copyWeek, /lockScheduleStaffRows\(client, sourceStaffIds\)[\s\S]*if \(rejectConflicts && conflicts > 0\)[\s\S]*SCHEDULE_COPY_WEEK_TARGET_CONFLICT[\s\S]*ROLLBACK/);
});

test('HR mirrors preserve the PostgreSQL calendar date in Europe/Kyiv', () => {
    const helper = hrRoute.match(/function toDateOnly\(value\) \{[^]*?\n\}/)?.[0] || '';
    assert.match(helper, /value\.getFullYear\(\)/);
    assert.match(helper, /value\.getMonth\(\) \+ 1/);
    assert.match(helper, /value\.getDate\(\)/);
    assert.doesNotMatch(helper, /toISOString\(\)/);
    assert.match(hrRoute, /const sourceDate = toDateOnly\(row\.shift_date\)/);
});
