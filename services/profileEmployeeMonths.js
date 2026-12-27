'use strict';

const { taskIsPersonalSql } = require('./taskModeSql');

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { loadPayrollPeriodLock } = require('./hrPayrollPeriod');
const { getEmployeePayrollPreview } = require('./payroll');
const { loadEmployeePayTerms, savedEmployeePayTerms } = require('./profileEmployeePayTerms');
const { loadPayrollSettlementReadModels } = require('./payrollSettlement');
const { taskWorkloadDateSql } = require('./taskCabinetProjection');
const { taskKpiCompletionJoinSql, taskKpiMissedDeadlineSql, taskKpiParticipantSql, taskKpiEligibleSql, taskKpiCompletedSql,
    taskKpiCreditInPeriodSql, taskKpiDaySql, taskKpiPeriodSql, taskKpiStatusSql } = require('./taskPerformancePolicy');
const { buildTaskVisibilityScope } = require('./taskPolicy');
const { taskUrl } = require('../js/task-links');
const { notArrivedDaysSql } = require('./hrAttendanceRuleSql');
const { visibleBreakIntervals } = require('./hrAttendanceBreaks');
const { recordBreakWarnings } = require('./hrBreakLimits');

const kyivDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });

function employeeMonthRange(month) {
    if (typeof month !== 'string' || !/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) return null;
    const [year, index] = month.split('-').map(Number);
    const dateAt = offset => new Date(Date.UTC(year, index - 1 + offset, 1)).toISOString().slice(0, 10);
    return { month, from: dateAt(0), to: dateAt(1), previousFrom: dateAt(-1) };
}

// «Не вийшов» by the one rule (RED-SCHEDULE-ABSENCE): overdue shifts without arrival or excuse plus
// explicit absent/no_show days; [from, to) like the month range.
async function loadEmployeeNotArrivedCount(db, staffId, { from, to }) {
    const { rows } = await db.query(
        `/* employee-not-arrived */ SELECT COUNT(*)::int AS count FROM (${notArrivedDaysSql({
            fromExpr: '$2::date', toExpr: '($3::date - 1)', staffFilter: '{staff} = $1'
        })}) not_arrived`,
        [staffId, from, to]
    );
    return Number(rows[0]?.count || 0);
}

async function loadEmployeeAttendance(db, staffId, { from, to }) {
    const { rows } = await db.query(
        `SELECT record_date::text AS date, planned_start::text AS planned, clock_in AS actual,
                late_minutes AS "lateMinutes", total_worked_minutes AS "workedMinutes", status
         FROM hr_time_records
         WHERE staff_id = $1 AND record_date >= $2::date AND record_date < $3::date
           AND business_context = $4
         ORDER BY record_date`,
        [staffId, from, to, DEFAULT_BUSINESS_CONTEXT]
    );
    return rows;
}

// The employee's own break history with the limit warnings the manager sees on «Сьогодні».
async function loadEmployeeBreaks(db, staffId, { from, to }, now) {
    const { rows } = await db.query(
        `SELECT record_date::text AS date, break_intervals, break_rules, clock_out, auto_closed
         FROM hr_time_records
         WHERE staff_id = $1 AND record_date >= $2::date AND record_date < $3::date
           AND business_context = $4 AND jsonb_typeof(break_intervals) = 'array'
         ORDER BY record_date DESC`,
        [staffId, from, to, DEFAULT_BUSINESS_CONTEXT]
    );
    return rows.map(row => {
        const { intervals } = visibleBreakIntervals(row.break_intervals);
        return {
            date: row.date,
            intervals: intervals.map(({ startedAt, endedAt }) => ({ startedAt, endedAt: endedAt || null })),
            warnings: recordBreakWarnings(row, intervals, now)
        };
    }).filter(day => day.intervals.length);
}

function amount(value) {
    return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
        ? Number(value) : null;
}

function projectPayrollDetail(data = {}) {
    return {
        lines: Array.isArray(data.lines) ? data.lines.map(line => ({
            label: line.label,
            kind: line.lineType || line.line_type,
            amount: amount(line.amount),
            quantity: amount(line.quantity),
            rate: amount(line.rate)
        })) : null,
        rates: Array.isArray(data.professionRateSummary) ? data.professionRateSummary.map(rate => ({
            profession: rate.profession_key || rate.professionKey,
            date: rate.work_date || rate.workDate || null,
            effectiveFrom: rate.effectiveFrom || null,
            effectiveTo: rate.effectiveTo || null,
            unit: rate.rate_unit || rate.rateUnit,
            rate: amount(rate.rate),
            minutes: amount(rate.actual_minutes),
            days: amount(rate.days),
            amount: amount(rate.amount),
            oneDay: rate.rate_source_order === 'day_exception' || rate.rate_source === 'payroll_day_exception',
            kind: rate.kind
        })) : null,
        shifts: amount(data.metrics?.daysWorked ?? data.daysWorked),
        physicalHours: amount(data.transparency?.physicalHours ?? data.physicalHours),
        baseRoleHours: amount(data.transparency?.baseRoleHours ?? data.baseRoleHours),
        additionalRoleHours: amount(data.transparency?.additionalRoleHours ?? data.additionalRoleHours),
        effectiveFrom: data.scheme?.effectiveFrom || data.schemeEffectiveFrom || null,
        effectiveTo: data.scheme?.effectiveTo || data.schemeEffectiveTo || null,
        hasBlockingIssues: Boolean(data.payrollBlockingIssues?.length)
    };
}

const EMPLOYEE_PAYROLL_ISSUES = {
    PAYROLL_FIXED_PARTIAL_MONTH_REVIEW_REQUIRED: 'partial_month',
    PAYROLL_FIXED_LEAVE_REVIEW_REQUIRED: 'leave',
    PAYROLL_MONTHLY_NORM_REQUIRED: 'monthly_norm',
    PAYROLL_MONTHLY_NORM_INVALID: 'monthly_norm',
    PAYROLL_RATE_UNRESOLVED: 'missing_rate',
    PAYROLL_PROFILE_VERSION_UNRESOLVED: 'missing_rate',
    PAYROLL_COMPENSATION_SNAPSHOT_MISSING: 'attendance',
    PAYROLL_COMPENSATION_SNAPSHOT_NOT_FINAL: 'attendance',
    PAYROLL_COMPENSATION_SNAPSHOT_MANUAL_REVIEW: 'attendance'
};

function projectEmployeePayrollIssues(calculation) {
    return (calculation?.payrollBlockingIssues || []).map(issue => {
        const review = issue.monthlyReview;
        const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : null;
        const profession = review?.professionKey || issue.professionKey;
        return {
            type: EMPLOYEE_PAYROLL_ISSUES[issue.code] || 'review',
            from: date(review?.from || issue.date),
            to: date(review?.to || issue.date),
            profession: /^[a-z_0-9]+$/.test(profession || '') ? profession : null
        };
    }).filter((issue, i, list) =>
        list.findIndex(other => other.type === issue.type && other.from === issue.from &&
            other.to === issue.to && other.profession === issue.profession) === i);
}

async function loadEmployeeSalary(db, staffId, range, { now = new Date() } = {}) {
    const ownership = await db.query(
        `SELECT EXISTS (SELECT 1 FROM hr_time_records
          WHERE staff_id = $1 AND record_date >= $2::date AND record_date < $3::date
            AND business_context IS DISTINCT FROM $4) AS conflict`,
        [staffId, range.from, range.to, DEFAULT_BUSINESS_CONTEXT]
    );
    if (ownership.rows[0]?.conflict !== false) return { state: 'unavailable', month: range.month };

    const [reportResult, lock, attendance, adjustmentResult] = await Promise.all([
        db.query(`SELECT gross_amount, deductions_amount, advances_amount, net_amount, status,
                         breakdown_json, generated_at, updated_at
                  FROM payroll_reports WHERE staff_id = $1 AND period_month = $2`, [staffId, range.month]),
        loadPayrollPeriodLock(range.month, db),
        loadEmployeeAttendance(db, staffId, range),
        db.query(`SELECT COALESCE(violation_date::text, created_at::date::text) AS date,
                         violation_date::text AS "violationDate", type, amount, reason,
                         COALESCE(status, 'applied') AS status, rule_code AS "ruleCode",
                         deduction_source AS "deductionSource"
                  FROM salary_adjustments WHERE staff_id = $1 AND month = $2
                  ORDER BY COALESCE(violation_date, created_at::date), id`, [staffId, range.month])
    ]);
    const report = reportResult.rows[0];
    const today = kyivDate.format(now);
    const snapshot = report || null;
    const canPreview = !snapshot && !lock.is_locked && range.month <= today.slice(0, 7);
    const calculated = canPreview ? await getEmployeePayrollPreview(staffId, range.month, db) : null;
    const calculation = snapshot?.breakdown_json || calculated;
    const calculationContexts = calculation?.businessContexts;
    if (Array.isArray(calculationContexts) && calculationContexts.some(context => context !== DEFAULT_BUSINESS_CONTEXT)) {
        return { state: 'unavailable', month: range.month };
    }
    const issues = projectEmployeePayrollIssues(calculation);
    const preview = calculated && (attendance.length || adjustmentResult.rows.some(row => row.status === 'applied')
        || calculated.lines.some(line => Number(line.amount) !== 0)) ? calculated : null;
    const blocked = !snapshot && issues.length > 0;
    const settlement = report ? (await loadPayrollSettlementReadModels(range.month, db, staffId)).reports[0] : null;
    if (settlement?.installments?.some(item => item.businessContext !== DEFAULT_BUSINESS_CONTEXT)) {
        return { state: 'unavailable', month: range.month };
    }
    const totals = settlement?.mode === 'installments' ? settlement.totals : null;
    const paid = totals?.paidAmount ?? (settlement?.mode === 'incomplete' && settlement.installments.length
        ? settlement.totals?.paidAmount : null);
    const late = attendance.filter(row => Number(row.lateMinutes) > 0).map(row => ({
        date: row.date,
        planned: row.planned,
        actual: row.actual,
        minutes: row.lateMinutes,
        adjustments: adjustmentResult.rows
            .filter(item => item.violationDate === row.date && /^DP-0[1-3]$/.test(item.ruleCode || ''))
            .map(item => ({ amount: amount(item.amount), status: item.status }))
    }));
    const detail = projectPayrollDetail(snapshot?.breakdown_json || preview || {});
    const historical = Boolean(snapshot || lock.is_locked);
    const payTerms = historical ? savedEmployeePayTerms(detail.rates) : await loadEmployeePayTerms(db, staffId, range, today);
    const visiblePreview = blocked ? null : preview;
    return {
        month: range.month,
        state: blocked ? 'blocked' : snapshot || preview ? 'ready' : 'empty',
        status: snapshot?.status || (visiblePreview ? 'preview' : null),
        staffId,
        payTerms,
        payTermsSource: historical ? 'recorded' : 'configured',
        issues,
        locked: lock.is_locked,
        updatedAt: snapshot?.generated_at || snapshot?.updated_at || (visiblePreview ? now.toISOString() : null),
        gross: amount(snapshot?.gross_amount ?? visiblePreview?.grossAmount),
        deductions: amount(snapshot?.deductions_amount ?? visiblePreview?.deductionsAmount),
        advances: amount(snapshot?.advances_amount ?? visiblePreview?.advancesAmount),
        net: amount(snapshot?.net_amount ?? visiblePreview?.netAmount),
        paid: amount(paid),
        balance: amount(totals?.outstandingAmount),
        legacyAccounted: settlement?.legacy?.legacyAccounted === true,
        detail,
        adjustments: adjustmentResult.rows.map(({ date, type, amount: value, reason, status, deductionSource }) =>
            ({ date, type, amount: amount(value), reason, status, ...(deductionSource ? { deductionSource } : {}) })),
        late,
        installments: (settlement?.installments || []).map(item => ({
            kind: item.kind,
            status: item.workflowStatus,
            scheduled: item.scheduledPaymentDate,
            calculated: item.calculatedAmount,
            approved: item.lockedAmount,
            movements: item.movements.map(movement => ({
                kind: movement.movementType,
                date: movement.actualPaymentDate,
                amount: movement.amount
            }))
        }))
    };
}

async function loadMonthlyTaskKpi(db, viewer, context, range) {
    const through = employeeDateOffset(range.to, -1);
    const params = [viewer.id, range.from, through, context];
    const visible = buildTaskVisibilityScope(viewer, params, 't');
    const { rows: [kpi] } = await db.query(
        `
        WITH credited AS (
            SELECT t.id, t.title, ${taskKpiDaySql('t.completed_at')} AS completion_day,
                   ${taskKpiCreditInPeriodSql('t', '$2::date', '$3::date')} AS completed,
                   completion.actor_user_id = $1 AS "completedByYou",
                   (TRUE ${visible}) AS visible
            FROM tasks t ${taskKpiCompletionJoinSql()}
            WHERE COALESCE(t.business_context, 'event_genix') = $4
              AND ${taskKpiPeriodSql('t', '$2::date', '$3::date')}
              AND ${taskKpiEligibleSql()}
              AND ${taskKpiParticipantSql('$1')}
        )
        SELECT COUNT(*)::int AS assigned, COUNT(*) FILTER (WHERE completed)::int AS done,
               ROUND(COUNT(*) FILTER (WHERE completed)::numeric * 100 / NULLIF(COUNT(*), 0))::int AS rate,
               COALESCE(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'date', completion_day,
                   'completedByYou', "completedByYou") ORDER BY completion_day DESC NULLS LAST, id DESC)
                   FILTER (WHERE completed AND visible), '[]'::jsonb) AS details
        FROM credited`, params
    );
    return {
        ...kpi, from: range.from, through,
        details: kpi.details.map(task => ({ ...task, link: taskUrl(task.id, { businessContext: context }) }))
    };
}

async function loadResultPeriod(db, staffId, userId, scope, range) {
    const taskParams = [userId, range.from, range.to, scope.activeContext];
    const params = [staffId, range.from, range.to];
    const bounds = [
        "($2::date::timestamp AT TIME ZONE 'Europe/Kyiv')",
        "($3::date::timestamp AT TIME ZONE 'Europe/Kyiv')"
    ];
    const within = column => `${column} >= ${bounds[0]} AND ${column} < ${bounds[1]}`;
    const completed = "(t.completed_at AT TIME ZONE 'UTC')";
    const deadline = "COALESCE(t.scheduled_end_at, t.deadline AT TIME ZONE 'UTC')";
    const [attendance, notArrived, tasks, checklists, training] = await Promise.all([
        loadEmployeeAttendance(db, staffId, range),
        loadEmployeeNotArrivedCount(db, staffId, range),
        db.query(
            `SELECT COUNT(*) FILTER (WHERE ${taskKpiCompletedSql()} AND ${within(completed)}
                       AND completion.actor_user_id = $1)::int AS "actuallyCompleted",
                    COUNT(*) FILTER (WHERE ${within(deadline)} AND ${deadline} < NOW()
                       AND ${taskKpiParticipantSql('$1')}
                       AND ${taskKpiMissedDeadlineSql('t', `(NOT ${taskKpiCompletedSql()} OR ${completed} > ${deadline})` )})::int AS overdue
             FROM tasks t ${taskKpiCompletionJoinSql()}
             WHERE COALESCE(t.business_context, 'event_genix') = $4
                AND ${taskKpiEligibleSql()}
                AND COALESCE(t.visibility, 'team') = 'team'
                AND ${taskKpiStatusSql()} NOT IN ('archived', 'cancelled')
                AND (t.outcome = 'missed' OR COALESCE(t.workflow_state, '') NOT IN ('archived', 'cancelled'))
                AND ((${within(completed)}) OR (${within(deadline)}))`, taskParams
        ),
        db.query(
            `SELECT COUNT(*)::int AS completed
             FROM hr_staff_profession_checklist_progress
             WHERE staff_id = $1 AND ${within('completed_at')}`, params
        ),
        db.query(
            `SELECT course.title, enrollment.completed_at AS date, course.profession_key AS profession
             FROM training_course_enrollment enrollment
             JOIN training_courses course ON course.id = enrollment.course_id
             WHERE enrollment.staff_id = $1 AND ${within('enrollment.completed_at')}
             ORDER BY enrollment.completed_at DESC`, params
        )
    ]);
    const arrivals = attendance.filter(row => row.actual && row.planned && row.lateMinutes != null);
    const late = arrivals.filter(row => Number(row.lateMinutes) > 0);
    return {
        month: range.month,
        from: range.from,
        through: employeeDateOffset(range.to, -1),
        attendance: {
            daysRecorded: attendance.length,
            present: attendance.filter(row => row.actual).length,
            absent: notArrived,
            measuredArrivals: arrivals.length,
            onTime: arrivals.length - late.length,
            late: late.length,
            lateMinutes: late.reduce((sum, row) => sum + Number(row.lateMinutes), 0)
        },
        tasks: tasks.rows[0],
        checklistCompleted: checklists.rows[0].completed,
        coursesCompleted: training.rows
    };
}

function employeeDateOffset(date, days) {
    const value = new Date(`${date}T00:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
}

function employeeComparisonRanges(range, today) {
    let current = range;
    let previousTo = range.from;
    if (today >= range.from && today < range.to) {
        const comparableDays = Math.min(Number(today.slice(-2)), Number(employeeDateOffset(range.from, -1).slice(-2)));
        current = { ...range, to: employeeDateOffset(range.from, comparableDays) };
        previousTo = employeeDateOffset(range.previousFrom, comparableDays);
    }
    return [current, { month: range.previousFrom.slice(0, 7), from: range.previousFrom, to: previousTo }];
}

async function loadDailyTaskResults(db, userId, scope, range, today) {
    const recentStart = employeeDateOffset(today, -6);
    const completedDate = taskKpiDaySql('t.completed_at');
    const utcDayStart = date => `((${date})::timestamp AT TIME ZONE 'Europe/Kyiv' AT TIME ZONE 'UTC')`;
    const within = (from, to) => `(t.completed_at >= ${utcDayStart(from)} AND t.completed_at < ${utcDayStart(to)})`;
    // Legacy dated completions without a matching event belong to the current primary owner in the chart.
    const { rows } = await db.query(
        `WITH days AS (
             SELECT $3::date + i AS date FROM generate_series(0, $4::date - $3::date - 1) AS series(i)
             UNION
             SELECT $5::date + i AS date FROM generate_series(0, 6) AS series(i)
         ), completed AS (
             SELECT ${completedDate} AS date,
                    COUNT(*) FILTER (WHERE classified.personal)::int AS personal,
                    COUNT(*) FILTER (WHERE NOT classified.personal)::int AS work
             FROM tasks t
             CROSS JOIN LATERAL (SELECT ${taskIsPersonalSql()} AS personal) classified
             ${taskKpiCompletionJoinSql()}
             WHERE COALESCE(t.business_context, 'event_genix') = $2
               AND t.status = 'done'
               AND (${within('$3::date', 'LEAST($4::date, $6::date + 1)')}
                    OR ${within('$5::date', '$6::date + 1')})
               AND CASE WHEN completion.id IS NULL THEN t.owner_user_id ELSE completion.actor_user_id END = $1
             GROUP BY 1
         ), overdue AS (
             SELECT COUNT(*)::int AS count
             FROM tasks t
             WHERE t.owner_user_id = $1 AND t.business_context = $2
               AND COALESCE(t.status, 'todo') NOT IN ('done', 'archived', 'cancelled')
               AND COALESCE(t.workflow_state, '') NOT IN ('done', 'archived', 'cancelled')
               AND ${taskWorkloadDateSql()} < $6::date
         )
         SELECT days.date::text AS date, COALESCE(completed.work, 0)::int AS work,
                COALESCE(completed.personal, 0)::int AS personal, overdue.count AS overdue
         FROM days CROSS JOIN overdue LEFT JOIN completed ON completed.date = days.date
         ORDER BY days.date`,
        [userId, scope.activeContext, range.from, range.to, recentStart, today]
    );
    const dates = rows.map(({ date, work, personal }) => ({ date, work, personal }));
    return {
        days: dates.filter(day => day.date >= recentStart && day.date <= today),
        monthDays: dates.filter(day => day.date >= range.from && day.date < range.to),
        overdue: rows[0]?.overdue || 0
    };
}

async function loadEmployeeResults(db, employee, userId, scope, range, options = {}) {
    const today = kyivDate.format(options.now || new Date());
    const [currentRange, previousRange] = employeeComparisonRanges(range, today);
    const viewer = options.viewer || { id: userId };
    const previousMonth = { from: range.previousFrom, to: range.from };
    const [current, previous, dailyTasks, taskKpi, previousTaskKpi, substitutions, breaks] = await Promise.all([
        loadResultPeriod(db, employee.id, userId, scope, currentRange),
        loadResultPeriod(db, employee.id, userId, scope, previousRange),
        loadDailyTaskResults(db, userId, scope, range, today),
        loadMonthlyTaskKpi(db, viewer, scope.activeContext, range),
        loadMonthlyTaskKpi(db, viewer, scope.activeContext, previousMonth),
        scope.activeContext === DEFAULT_BUSINESS_CONTEXT ? db.query(
            `SELECT id::text AS id, work_date::text AS date, state,
                    CASE WHEN staff_id = $1 THEN 'replacement' ELSE 'original' END AS role,
                    (source_type = 'hr_shift' AND slot_key = 'partial') AS partial,
                    input_json->>'professionKey' AS "professionKey",
                    ARRAY(
                        SELECT role.value->>'professionKey'
                        FROM jsonb_array_elements(CASE
                            WHEN source_type = 'hr_shift' AND slot_key = 'partial'
                              AND jsonb_typeof(source_snapshot->'simultaneousRoles') = 'array'
                            THEN source_snapshot->'simultaneousRoles' ELSE '[]'::jsonb END
                        ) WITH ORDINALITY AS role(value, position)
                        WHERE jsonb_typeof(role.value->'professionKey') = 'string'
                        ORDER BY role.position
                    ) AS "simultaneousProfessionKeys"
             FROM staff_substitutions
             WHERE business_context = $4 AND (staff_id = $1 OR original_staff_id = $1)
               AND work_date >= $2::date AND work_date < $3::date
             ORDER BY work_date DESC, staff_substitutions.id DESC`,
            [employee.id, range.from, range.to, DEFAULT_BUSINESS_CONTEXT]
        ) : null,
        scope.activeContext === DEFAULT_BUSINESS_CONTEXT
            ? loadEmployeeBreaks(db, employee.id, range, options.now || new Date()) : null
    ]);
    current.tasks.completed = taskKpi.done;
    previous.tasks.completed = previousTaskKpi.done;
    return { state: 'ready', month: range.month, current, previous, dailyTasks, taskKpi,
        currentAssignments: employee.profession_assignments || [],
        ...(substitutions ? { substitutions: substitutions.rows } : {}),
        ...(breaks ? { breaks } : {}) };
}

module.exports = { employeeMonthRange, loadEmployeeSalary, loadEmployeeResults, employeeComparisonRanges };
