const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const page = fs.readFileSync(path.join(root, 'js', 'staff-page.js'), 'utf8');
const hrPage = require('./helpers/hr-page-source').hrPageRuntimeSource();
const shell = fs.readFileSync(path.join(root, 'js', 'staff-schedule-shell.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css', 'pages-hr-staff.css'), 'utf8');
const liveWriteSmoke = require('../scripts/live-staff-schedule-write-smoke');

test('staff schedule exposes one day status and reusable segment editors', () => {
    assert.match(shell, /<legend id="schStatusLegend">Статус дня<\/legend>/);
    assert.match(shell, /name="schStatusChoice" value="dayoff"/);
    assert.match(shell, /<select id="schStatus" aria-labelledby="schStatusLegend" hidden>/);
    assert.match(shell, /id="schSegmentsList"/);
    assert.match(shell, /id="schAddSegmentBtn"[^>]*>Додати зміну/);
    assert.match(shell, /id="schPrimaryProfession"/);
    assert.match(shell, /id="schPlanSummary"[^>]*aria-live="polite"/);
    assert.match(shell, /id="schNonWorkingWarning"/);
    assert.match(shell, /id="fillSegmentsList"/);
    assert.match(shell, /id="fillAddSegmentBtn"/);
    assert.match(shell, /id="fillPrimaryProfession"/);
    assert.match(shell, /повний шаблон застосовується|Повний шаблон застосовується/);
});

test('segment cards separate unpaid and paid simultaneous roles and keep keyboard-safe controls', () => {
    assert.match(page, /data-segment-field="profession"/);
    assert.match(page, /data-segment-field="start"/);
    assert.match(page, /data-segment-field="end"/);
    assert.match(page, /data-segment-field="break"/);
    assert.match(page, /data-segment-field="note"/);
    assert.match(page, /Додаткова роль без доплати/);
    assert.match(page, /data-segment-field="additional-unpaid"/);
    assert.match(page, /без окремої оплати/);
    assert.match(page, /Додати оплачуване суміщення/);
    assert.match(page, /data-segment-field="paid-profession"/);
    assert.match(page, /data-segment-field="paid-start"/);
    assert.match(page, /data-segment-field="paid-end"/);
    assert.match(page, /data-segment-field="paid-multiplier"/);
    assert.match(page, /data-segment-action="up"/);
    assert.match(page, /data-segment-action="down"/);
    assert.match(page, /data-segment-action="remove"/);
    assert.match(page, /Максимум \$\{STAFF_SCHEDULE_MAX_SEGMENTS\} блоків на день/);
});

test('client validation blocks invalid and overlapping paid plans before save', () => {
    assert.match(page, /function validateSchedulePlan/);
    assert.match(page, /Початок і завершення не можуть збігатися/);
    assert.match(page, /HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION/);
    assert.match(page, /Перерва має бути коротшою за тривалість сегмента/);
    assert.match(page, /HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT/);
    assert.match(page, /Для нічного плану з кількома блоками явно оберіть день кожного блоку/);
    assert.match(page, /errorCodes: \[\.\.\.new Set\(errorCodes\)\]/);
    assert.match(page, /left\.startMinutes < right\.endMinutes && right\.startMinutes < left\.endMinutes/);
    assert.match(page, /Для одночасної роботи використайте оплачувану додаткову роль, а не другий блок/);
    assert.match(page, /function scheduleOverlappingSegmentIndexes/);
    assert.match(page, /function applySchedulePlanOverlapState/);
    assert.match(page, /card\.setAttribute\('aria-invalid', 'true'\)/);
    assert.match(page, /function scheduleOverlapConversionAnalysis/);
    assert.match(page, /function buildScheduleOverlapConversionSegments/);
    assert.match(page, /function bindScheduleOverlapConversionControls/);
    assert.match(page, /data-schedule-overlap-convert/);
    assert.match(page, /data-schedule-overlap-break-target/);
    assert.match(page, /paidRoles\.length > 1/);
    assert.match(page, /Перетворити на одночасні ролі/);
    assert.match(page, /function normalizeSchedulePaidRoleSegments/);
    assert.match(page, /Вкажіть початок оплати в межах зміни/);
    assert.match(page, /Зміна закінчується о/);
    assert.match(page, /HR_SHIFT_PAID_ROLE_RATE_REQUIRED/);
    assert.match(page, /rateSource === 'staff_profession_rates\.hourly_rate'/);
    assert.match(page, /STAFF_SCHEDULE_PAYROLL_READ_ROLES/);
    assert.match(page, /scheduleCanViewPayrollAmounts/);
    assert.match(page, /data-schedule-save-validation/);
    assert.match(page, /applySchedulePlanFieldErrors/);
    assert.match(page, /qualifiedStaff\.some\(staff => !staffHasProfession\(staff, role\)\)/);
    assert.match(page, /Основна роль дня має бути основною професією одного з блоків/);
    assert.match(page, /saveButton\.disabled = pending \|\| readOnly \|\| !validation\.valid/);
    assert.match(page, /Фізичний час/);
    assert.match(page, /Оплачувані роль-години/);
    assert.match(page, /paidRoleMinutes/);
    assert.match(page, /role\.professionKey !== candidate\.professionKey/);
    assert.match(page, /candidate\.kind === 'partial'/);
    assert.match(page, /Перерва не буде розподілена автоматично/);
    assert.match(page, /Для нічних блоків виправте перетин вручну/);
    assert.match(page, /понад два блоки/);
    assert.match(hrPage, /HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION/);
    assert.match(hrPage, /HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT/);
});

test('day plan accepts 24-hour times and compact mobile input without accepting AM/PM', () => {
    const from = page.indexOf('function scheduleTimeToMinutes(');
    const to = page.indexOf('function schedulePlanDefaultDate(');
    const normalize = vm.runInNewContext(`${page.slice(from, to)}\nnormalizeSchedulePlanTimeInput`);
    const input = (value, editableDayPlan = true) => ({ value, hasAttribute: () => editableDayPlan });
    for (const [value, expected] of [
        ['00:00', '00:00'], ['915', '09:15'], [' 2315 ', '23:15'], ['09:15', '09:15'],
        ['24:00', ''], ['1260', ''], ['9:15 PM', ''], ['15:30:00', ''], ['1', ''], ['', '']
    ]) {
        assert.equal(normalize(input(value)), expected, value);
    }
    assert.equal(normalize(input('15:30:00', false)), '15:30');
});

test('paid time errors identify the entered boundary and preserve valid overnight splitting', () => {
    const source = (start, next) => page.slice(page.indexOf(`function ${start}(`), page.indexOf(`function ${next}(`));
    const normalize = vm.runInNewContext([
        source('scheduleTimeToMinutes', 'normalizeSchedulePlanTime'),
        source('scheduleSegmentAbsoluteBounds', 'applySchedulePaidPeriod'),
        source('schedulePeriodDates', 'updateSchedulePeriodLabels'),
        source('normalizeSchedulePaidRoleSegments', 'buildScheduleOverlapConversionSegments'),
        'normalizeSchedulePaidRoleSegments'
    ].join('\n'), { scheduleSegmentClientKey: () => 'split' });
    const plan = (intervalStart, intervalEnd, shiftStart = '15:30', shiftEnd = '20:00') => normalize([{
        shiftStart, shiftEnd, breakMinutes: 0,
        additionalRoles: [{ professionKey: 'second_role', compensationMode: 'paid_hourly', intervalStart, intervalEnd }]
    }]);
    assert.deepEqual(Array.from(plan('15:00', '17:00').errors, row => row.field), ['paid-start']);
    assert.deepEqual(Array.from(plan('15:30', '20:30').errors, row => row.field), ['paid-end']);
    assert.deepEqual(Array.from(plan('17:00', '16:00').errors, row => row.field), ['paid-start', 'paid-end']);
    const daytime = plan('15:30', '17:00').segments;
    assert.deepEqual(Array.from(daytime, segment => [segment.shiftStart, segment.shiftEnd]), [
        ['15:30', '17:00'], ['17:00', '20:00']
    ]);
    const overnight = plan('23:00', '01:00', '22:00', '03:00').segments;
    assert.deepEqual(Array.from(overnight, segment => [segment.shiftStart, segment.shiftEnd]), [
        ['22:00', '23:00'], ['23:00', '01:00'], ['01:00', '03:00']
    ]);
    assert.deepEqual(Array.from(plan('23:00', '03:30', '22:00', '03:00').errors, row => row.field), ['paid-end']);
});

test('physical summary merges overlap before applying one break per physical interval', () => {
    assert.match(page, /maxBreakMinutes:\s*item\.breakMinutes/);
    assert.match(page, /last\.maxBreakMinutes = Math\.max\(last\.maxBreakMinutes, item\.breakMinutes\)/);
    assert.match(page, /durationMinutes - Math\.min\(durationMinutes, item\.maxBreakMinutes\)/);
    assert.doesNotMatch(page, /const totalBreakMinutes = segments\.reduce/);
});

test('single and fill-week saves send the normalized segment contract', () => {
    assert.match(page, /payload\.segments = dayPlan\.segments/);
    assert.match(page, /payload\.primaryProfessionKey = dayPlan\.primaryProfessionKey/);
    assert.match(page, /segments:\s*validation\.segments\.map/);
    assert.match(page, /primaryProfessionKey:\s*professionKey/);
    assert.match(page, /scheduleSegmentsWithShiftPreferences\(segmentTemplate, preferences, date\)/);
    assert.match(page, /_staffFillMutationPending = true/);
    assert.match(page, /finally\s*\{[\s\S]*_staffFillMutationPending = false/);
});

test('legacy HR shift modal cannot flatten a multi-segment plan and links to the canonical editor', () => {
    assert.match(hrPage, /legacyHrShiftHasMultipleSegments/);
    assert.match(hrPage, /compatibility envelope/);
    assert.match(hrPage, /Редагування тут вимкнено, щоб не втратити блоки/);
    assert.match(hrPage, /openCanonicalShiftDayPlan/);
    assert.match(hrPage, /StaffSchedulePage\?\.openDayPlan/);
    assert.match(hrPage, /Multi-segment план можна редагувати лише у «Графіку команди»/);
    assert.match(page, /openDayPlan: openScheduleDayPlan/);
});

test('legacy HR shift editor displays an agreement conflict without marking the plan stale', () => {
    const start = hrPage.indexOf('function legacyHrShiftMutationErrorMessage(');
    const end = hrPage.indexOf('\nasync function openCanonicalShiftDayPlan', start);
    const context = vm.createContext({ hrScheduleableStaffErrorMessage: (_, fallback) => fallback });
    const formatError = vm.runInContext(hrPage.slice(start, end) + '\nlegacyHrShiftMutationErrorMessage', context);
    const message = 'Зміна має погоджену підміну. Перегляньте її в журналі «Підміни».';
    assert.equal(formatError({ status: 409, code: 'SUBSTITUTION_SOURCE_FROZEN', error: message }), message);
    assert.match(formatError({ status: 409, code: 'HR_SHIFT_PLAN_STALE' }), /План дня вже змінив інший менеджер/);
});

test('single save keeps an optimistic plan version and handles stale conflicts without closing the modal', () => {
    assert.match(page, /planUpdatedAt: scheduleEntryPlanUpdatedAt\(entry\)/);
    assert.match(page, /expectedUpdatedAt: editingSession\.planUpdatedAt/);
    assert.match(page, /HR_SHIFT_PLAN_STALE/);
    assert.match(page, /Ваші поля не перезаписані/);
    assert.match(page, /Оновити з сервера/);
    assert.match(page, /Залишити мої дані/);
    assert.match(page, /await offerStaleSchedulePlanRefresh\(editingSession\)/);
    assert.match(page, /if \(shouldRefresh && scheduleModalSessionIsCurrent\(session\)\) await refreshStaleScheduleModalPlan\(session\)/);
    assert.match(page, /await refreshStaleScheduleModalPlan\(session\)/);
});

test('rejected freelance cancellation restores only removed blocks and the automatic day status', () => {
    const status = { value: 'dayoff' };
    let currentSegments = [];
    let restored;
    const restore = vm.runInNewContext(page.slice(
        page.indexOf('function restoreStagedFreelanceBlocks('),
        page.indexOf('function bindSchedulePlanEditor(')
    ) + '\nrestoreStagedFreelanceBlocks', {
        document: { getElementById: id => id === 'schStatus' ? status : { value: 'animator' }, querySelector: () => null },
        readSchedulePlanSegments: () => currentSegments.slice(),
        scheduleEntrySegmentsForUi: () => [],
        renderSchedulePlanEditor: (_scope, segments) => { restored = Array.from(segments); },
        toggleTimeFields: () => {}
    });
    const rejected = { id: '8', clientKey: 'freelance-8', workMode: 'freelance' };
    const session = {
        statusBeforeFreelanceCancellation: 'working',
        cancelFreelanceSegmentIds: new Set([rejected.id]),
        freelanceCancellationDraft: new Map([[rejected.id, { segment: rejected, index: 0 }]])
    };
    restore(session);
    assert.equal(status.value, 'working');
    assert.deepEqual(restored, [rejected]);
    assert.equal(session.cancelFreelanceSegmentIds.size, 0);

    const edited = { id: '9', clientKey: 'regular-9', shiftStart: '15:30' };
    currentSegments = [edited];
    status.value = 'remote';
    session.cancelFreelanceSegmentIds.add(rejected.id);
    session.freelanceCancellationDraft.set(rejected.id, { segment: rejected, index: 0, before: edited.clientKey });
    restore(session);
    assert.deepEqual(restored, [rejected, edited]);
    assert.equal(status.value, 'remote');
});

test('cells, role sections, export and print use segments instead of envelope duration', () => {
    assert.match(page, /segments\.slice\(0, 2\)|displaySegments\.slice\(0, 2\)/);
    assert.doesNotMatch(page, /const displaySegments = hasSectionMatch/);
    assert.match(page, /sch-segment-more/);
    assert.match(page, /sch-month-summary/);
    assert.match(page, /segment\.additionalProfessionKeys\.includes\(normalizedSectionProfession\)/);
    assert.match(page, /function scheduleExportCell/);
    assert.match(page, /schedulePlanMetrics\(segments\)\.plannedMinutes/);
    assert.match(page, /Разом: \$\{formatScheduleMinutes/);
    assert.match(page, /buildScheduleWorkbookHtml\(\{ print: true \}\)/);
    assert.match(page, /class="schedule-day-cell status-\$\{status\}/);
    assert.match(page, /class="sch-cell-main"/);
    assert.match(page, /class="sch-cell-meta"/);
    assert.match(page, /function sortScheduleSegmentsForUi\(segments = \[\], fallbackProfessionKey = '', options = \{\}\)/);
    assert.match(page, /return sortScheduleSegmentsForUi\(rawSegments, fallbackProfessionKey,/);
    assert.match(page, /aria-current="true"/);
    assert.doesNotMatch(page, /metaContent\.push\(cellHealthBadges\)/);
    assert.match(page, /\$\{cellHealthBadges\}\s*<\/td>/);
    assert.match(page, /function bindScheduleLayoutViewportSync/);
    assert.match(page, /staffScheduleLayoutMediaQuery\.addEventListener\('change'/);
    assert.match(css, /#scheduleWrapper:not\(\.is-long-range\) \.schedule-table[\s\S]*table-layout:\s*fixed/);
    assert.match(css, /td\.schedule-day-cell\.status-working/);
    assert.match(css, /\.schedule-health-badge\.is-critical\s*\{[\s\S]*background:\s*#DC2626;/);
    assert.match(css, /tr\.is-schedule-focus td\s*\{[\s\S]*box-shadow:\s*inset 0 -2px 0 #2563EB;/);
    assert.match(css, /td\.schedule-day-cell\.today-col::before\s*\{\s*content:\s*none;/);
    assert.doesNotMatch(css, /td\.schedule-day-cell\.today-col::before\s*\{[\s\S]{0,240}height:\s*2px/);
    assert.match(css, /td\.schedule-day-cell\.today-col\s*\{[\s\S]*background-image:\s*linear-gradient/);
    assert.match(css, /schedule-table thead th:first-child\s*\{[\s\S]*background:\s*linear-gradient\(180deg, #F8FAFC, #F1F5F9\)/);
    assert.match(css, /dark-mode\[data-page-group="hr"\] \.schedule-table thead th:first-child,[\s\S]*background:\s*linear-gradient\(180deg, #0F172A, #111827\)/);
    assert.match(page, /function syncScheduleDepartmentFilterScrollCue/);
    assert.match(page, /function keepScheduleDepartmentChipVisible/);
    assert.match(page, /dataset\.canScrollRight/);
    assert.doesNotMatch(page, /dept-chip\[aria-pressed="true"\][\s\S]{0,160}scrollIntoView/);
    // A-12: the chip title and name say what its number counts.
    assert.match(page, /title="\$\{escapeHtml\(`\$\{label\}: \$\{countLabel\}`\)\}"/);
    assert.match(css, /dept-filter\[data-can-scroll-left="true"\]\[data-can-scroll-right="false"\][\s\S]*mask-image:\s*linear-gradient/);
});

test('segment editor keeps dark and 320-390px layouts explicit', () => {
    assert.match(css, /\.sch-segment-card\.is-active/);
    assert.match(css, /\.sch-segment-card\.has-overlap/);
    assert.match(css, /\.sch-plan-summary\.has-error/);
    assert.match(css, /body\.dark-mode \.sch-segment-card/);
    assert.match(css, /@media \(max-width: 390px\)/);
    assert.match(css, /\.sch-overlap-conversion select/);
    assert.match(css, /#schModalOverlay \.sch-modal--schedule/);
    assert.match(css, /grid-template-columns:\s*minmax\(0, 1fr\)/);
    assert.match(css, /\.sch-paid-role-grid/);
    assert.match(css, /\.sch-save-validation/);
    assert.match(css, /\.sch-field-error/);
});

test('schedule health and forecast use segment roles and time windows', () => {
    assert.match(page, /code: 'overlapping_segments'/);
    assert.match(page, /code: 'long_segment'/);
    assert.match(page, /code: 'long_total_day'/);
    assert.match(page, /code: 'booking_outside_availability'/);
    assert.match(page, /scheduleHealthSegmentRoles\(segment\)/);
    assert.match(page, /function staffingForecastScheduledCounts\(date, staffList = \[\], atMinutes = null\)/);
    assert.match(page, /coverageSlots/);
    assert.match(page, /bookings_timeline_windows_v2/);
});

test('live write smoke snapshots and restores the complete versioned segment plan', () => {
    const entry = {
        staff_id: 17,
        date: '2026-07-14',
        status: 'working',
        shift_start: '09:00',
        shift_end: '20:00',
        note: 'Original day note',
        profession_key: 'reception',
        primary_profession_key: 'reception',
        planUpdatedAt: '2026-07-14T10:00:00.000000Z',
        planned_minutes: 630,
        segments: [
            {
                id: 71,
                professionKey: 'reception',
                shiftStart: '09:00',
                shiftEnd: '13:00',
                breakMinutes: 0,
                note: 'Front desk',
                additionalProfessionKeys: ['manager']
            },
            {
                id: 72,
                professionKey: 'manager',
                shiftStart: '13:00',
                shiftEnd: '20:00',
                breakMinutes: 30,
                note: 'Manager block',
                additionalProfessionKeys: []
            }
        ]
    };

    const snapshot = liveWriteSmoke.schedulePayloadFromEntry(entry, { id: 17, role_type: 'reception' });
    assert.equal(snapshot.expectedUpdatedAt, entry.planUpdatedAt);
    assert.equal(snapshot.plannedMinutes, 630);
    assert.deepEqual(snapshot.segments.map(segment => segment.id), [71, 72]);
    assert.deepEqual(snapshot.segments[0].additionalProfessionKeys, ['manager']);

    const restore = liveWriteSmoke.restorePayloadFromSnapshot(
        snapshot,
        '2026-07-14T10:05:00.000000Z'
    );
    assert.equal(restore.expectedUpdatedAt, '2026-07-14T10:05:00.000000Z');
    assert.deepEqual(restore.segments, snapshot.segments);
    assert.notEqual(restore.segments, snapshot.segments);
});

test('live write smoke refuses an incomplete working snapshot before mutation', () => {
    assert.throws(
        () => liveWriteSmoke.schedulePayloadFromEntry({
            staff_id: 17,
            date: '2026-07-14',
            status: 'working',
            shift_start: '09:00',
            shift_end: '18:00',
            profession_key: 'reception',
            planUpdatedAt: '2026-07-14T10:00:00.000000Z',
            segments: [{ professionKey: 'reception', shiftStart: '09:00', shiftEnd: '18:00' }]
        }, { id: 17, role_type: 'reception' }),
        /stable id is required for safe restore/
    );
});

test('quick «Додати зміну» dialog: template chips, «гг:хх» placeholders, block position and night hint (Q1)', () => {
    assert.doesNotMatch(shell, /placeholder="09:00"/);
    assert.match(shell, /name="shiftStart"/);
    assert.match(shell, /placeholder="гг:хх"[^>]*name="shiftStart"/);
    assert.match(shell, /placeholder="гг:хх"[^>]*name="shiftEnd"/);
    assert.match(shell, /data-quick-templates role="group"/);
    assert.match(shell, /data-quick-block hidden/);
    assert.match(shell, /data-quick-night-hint aria-live="polite" hidden/);
    // Г25: one day-off chip with a type switch; the chosen type becomes the day status.
    assert.match(page, /chip\(SCHEDULE_QUICK_OFF_TYPES\[offType\], 'одразу зберегти'/);
    assert.match(page, /setAttribute\('aria-label', 'Тип дня'\)/);
    assert.match(page, /chip\('Інше…', 'свій час'/);
    // Г9: no autofocus on the start field; time fields stay hidden until «Інше…».
    assert.doesNotMatch(page, /form\.elements\.shiftStart\.focus\(\);/);
    assert.match(page, /setTimeFieldsHidden\(!original && mode\.value === 'regular'\)/);
    assert.match(shell, /data-quick-time-fields/);
    assert.match(page, /Блок \$\{position \+ 1\} з \$\{daySegments\.length\}/);
    assert.match(page, /saveScheduleEntry\(staff\.id, date, null, null, offStatus,/);
    assert.match(page, /remoteDay \? 'remote'/);
    assert.match(page, /Натисніть «\$\{offLabel\}» ще раз, щоб підтвердити\./);

    const source = (start, next) => page.slice(page.indexOf(`function ${start}(`), page.indexOf(`function ${next}(`));
    const helpers = vm.runInNewContext([
        source('scheduleTimeToMinutes', 'normalizeSchedulePlanTimeInput'),
        page.slice(page.indexOf('function scheduleDayLabel('), page.indexOf('async function chooseFreelanceStaff(')),
        '({ scheduleNightHintText, scheduleSavedToastText, scheduleTypicalShiftChoices, scheduleQuickOffType, rememberScheduleQuickOffType })'
    ].join('\n'), {
        localStorage: (() => { const store = new Map(); return { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) }; })(),
        parseScheduleDateInput: value => new Date(`${value}T00:00:00`),
        STAFF_SCHEDULE_STATUS_LABELS: { dayoff: 'Вихідний', vacation: 'Відпустка' },
        SCHEDULE_SHIFT_PREFERENCE_DAY_LABELS: { weekday: 'ПН-ПТ', weekend: 'СБ-НД' },
        normalizeScheduleStatus: status => status,
        schedulePlanIsWorkingStatus: status => ['working', 'remote'].includes(status),
        scheduleSegmentTimeLabel: segment => `${segment.shiftStart}–${segment.shiftEnd}`,
        scheduleShortTimeRange: (start, end) => (start.endsWith(':00') && end.endsWith(':00')
            ? `${start.slice(0, 2)}–${end.slice(0, 2)}` : `${start}–${end}`),
        scheduleStaffDisplayName: staff => staff.name,
        scheduleShiftPreferenceDayType: date => (new Date(`${date}T00:00:00`).getDay() % 6 === 0 ? 'weekend' : 'weekday'),
        scheduleShiftPreferencesForProfession: () => [
            { dayType: 'weekday', startTime: '11:00', endTime: '20:00', source: 'saved' },
            { dayType: 'weekend', startTime: '09:00', endTime: '20:00', source: 'fallback' }
        ]
    });
    assert.match(helpers.scheduleNightHintText('2026-12-14', '22:00', '06:00'), /^Закінчиться наступного дня — .+ о 06:00\.$/);
    assert.equal(helpers.scheduleNightHintText('2026-12-14', '09:00', '18:00'), '');
    assert.equal(helpers.scheduleNightHintText('2026-12-14', '', '06:00'), '');
    const person = { name: 'Шарлай Сергій' };
    assert.equal(helpers.scheduleSavedToastText(person, 'working', [{ shiftStart: '22:00', shiftEnd: '06:00' }]),
        'Зміну збережено · Шарлай Сергій · 22:00–06:00');
    assert.equal(helpers.scheduleSavedToastText(person, 'dayoff'), 'Зміну збережено · Шарлай Сергій · Вихідний');
    assert.equal(helpers.scheduleQuickOffType(), 'dayoff');
    assert.equal(helpers.rememberScheduleQuickOffType('sick'), 'sick');
    assert.equal(helpers.scheduleQuickOffType(), 'sick');
    assert.equal(helpers.rememberScheduleQuickOffType('bogus'), 'dayoff');
    assert.equal(helpers.scheduleQuickOffType(), 'dayoff');
    const weekend = helpers.scheduleTypicalShiftChoices([], 'admin', '2026-12-19');
    assert.deepEqual(Array.from(weekend, choice => `${choice.label} ${choice.tag} ${choice.hint}`),
        ['09–20 типова одразу зберегти', '11–20 ПН-ПТ одразу зберегти']);
    const weekday = helpers.scheduleTypicalShiftChoices([], 'admin', '2026-12-17');
    assert.equal(weekday[0].typical, true);
    assert.equal(weekday[0].label, '11–20');
    // One toast format for the quick dialog and «План дня».
    assert.doesNotMatch(page, /showNotification\('Зміну збережено · ' \+/);
    assert.match(page, /: scheduleSavedToastText\(worker, status, showTime \? validation\.segments : \[\]\)/);
});

test('«План дня» P1: status switch, block rows, one day note, rare fields and pay under «Більше»', () => {
    const modal = shell.slice(shell.indexOf('id="schModalOverlay"'), shell.indexOf('id="fillWeekOverlay"'));
    assert.match(modal, /<p id="schModalContext" class="sch-modal-context"><\/p>/);
    assert.match(modal, /data-status-switch/);
    const moreStart = modal.indexOf('id="schPlanMore"');
    assert.ok(moreStart > 0);
    assert.ok(modal.indexOf('id="schNote"') < moreStart, 'day note is on the first screen');
    assert.ok(modal.indexOf('id="schShiftPreferencePanel"') < moreStart, 'typical shifts are on the first screen');
    assert.ok(modal.indexOf('id="schPrimaryProfession"') > moreStart, 'primary role list is under «Більше»');
    assert.ok(modal.indexOf('id="schReplaceBtn"') > moreStart, 'substitution lives in one place under «Більше»');
    assert.ok(modal.indexOf('class="sch-history-panel"') > moreStart);
    assert.doesNotMatch(modal, /Примітка та підміна|Налаштування та підсумок дня/);
    assert.doesNotMatch(modal, /робочі зміни дня буде видалено/, 'the warning text is built only when shifts exist');
    assert.match(page, /зміни дня \$\{savedSegments\.map\(scheduleSegmentTimeLabel\)\.join\(', '\)\} буде видалено/);
    assert.match(page, /warning\.hidden = visible \|\| !savedSegments\.length/);

    const card = page.slice(page.indexOf('function renderSchedulePlanSegmentCard('), page.indexOf('function readSchedulePlanSegments('));
    assert.doesNotMatch(card, /sch-period-menu|Дії зміни|data-segment-action="transfer"/);
    assert.match(card, /<span class="sch-period-edit" aria-hidden="true">Змінити<\/span>/);
    assert.match(card, /<summary>Більше: нічна зміна, примітка, ролі, оплата<\/summary>/);
    const more = card.indexOf('data-segment-more');
    assert.ok(card.indexOf('data-day-pay-slot data-pay-purpose="base_replacement"') > more, 'pay is placed under «Більше»');
    assert.ok(card.indexOf('Додати оплачуване суміщення') > more);
    // Placement only: the pay slots keep their visibility rules.
    assert.match(card, /\$\{scope === 'schedule' && segment\.workMode !== 'freelance' \? `<div data-day-pay-slot/);
    assert.match(card, /\$\{scope === 'schedule' && segment\.workMode === 'freelance' && scheduleCanViewPayrollAmounts\(\)/);
    assert.match(page, /document\.getElementById\('schModalTitle'\)\.textContent = `\$\{canEdit \? 'План дня' : 'Перегляд плану'\} · \$\{emp\.name\}`/);
    assert.doesNotMatch(page, /— \$\{date\}`/);
    assert.match(css, /#schModalOverlay \.sch-modal label,[\s\S]*?text-transform: none/);
});

test('shift time is short only when both ends are whole hours (Г12)', () => {
    const grab = name => {
        const match = page.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n}\\n'));
        assert.ok(match, name + ' exists');
        return match[0];
    };
    const sandbox = { scheduleTimeToMinutes: value => {
        const m = String(value || '').match(/^(\d{1,2}):(\d{2})/);
        return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    } };
    vm.createContext(sandbox);
    vm.runInContext([
        'normalizeSchedulePlanTime', 'scheduleCompactSegmentTime', 'scheduleCompactTimePair', 'scheduleShortTimeRange'
    ].map(grab).join('\n'), sandbox);
    assert.equal(sandbox.scheduleShortTimeRange('11:00', '20:00'), '11–20');
    assert.equal(sandbox.scheduleShortTimeRange('16:00', '20:30'), '16:00–20:30');
    assert.equal(sandbox.scheduleShortTimeRange('15:30', '20:00'), '15:30–20:00');
});
