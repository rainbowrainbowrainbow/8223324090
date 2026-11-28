'use strict';

const { loadPayrollConditionContext, resolvePayrollConditions } = require('./hrPayrollConditions');
const { normalizeProfessionKey } = require('./professions');

// PostgreSQL DATE values use the server's local calendar date.
const dateFormatter = new Intl.DateTimeFormat('sv-SE');
const localDate = value => dateFormatter.format(value);

function shiftDate(value, days) {
    const date = new Date(value + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

function projectTerm(conditions, purpose, from, to, today, hireDate = null) {
    return {
        profession: conditions.professionKey,
        kind: purpose === 'additional' ? 'additional' : 'base',
        unit: conditions.rateUnit,
        rate: conditions.rate,
        from,
        to,
        future: [conditions.effectiveFrom, hireDate].some(start => start && start > today),
        oneDay: Boolean(conditions.exception)
    };
}

function rolesForConditions(context, staffId, base) {
    const result = base ? [{ profession: base, purpose: 'base_replacement' }] : [];
    for (const [key, assignment] of context.assignments) {
        const [owner, profession] = key.split(':');
        if (Number(owner) === staffId && profession !== base &&
            assignment.status === 'active' && assignment.admission_status === 'approved') {
            result.push({ profession, purpose: 'additional' });
        }
    }
    return result;
}

function collectStableTerms(context, staffId, role, from, end, today, hireDate) {
    const result = [];
    const { profession, purpose } = role;
    let active;
    for (let date = from; date < end; date = shiftDate(date, 1)) {
        const conditions = resolvePayrollConditions(context, staffId, profession, date, purpose, { ignoreException: true });
        if (!(conditions.rate > 0)) {
            active = null;
            continue;
        }
        const rates = context.profiles.profilesById.get(conditions.profileId)?.versions
            .find(version => version.id === conditions.profileVersionId)?.dayRates;
        const varied = conditions.rateUnit !== 'month' && rates?.size > 0;
        const key = JSON.stringify([conditions.profileVersionId, conditions.assignmentId, conditions.sourceOrder,
            conditions.rateUnit, varied ? null : conditions.rate, conditions.schemeType]);
        if (!active || active.key !== key) {
            const term = projectTerm(conditions, purpose, date, date, today, hireDate);
            active = { key, term };
            if (varied) {
                term.rate = null;
                term.weekdayRates = [];
            }
            result.push(term);
        } else {
            active.term.to = date;
        }
        if (varied && !active.term.weekdayRates.some(item => item.day === conditions.isoWeekday)) {
            active.term.weekdayRates.push({ day: conditions.isoWeekday, rate: conditions.rate });
        }
    }
    for (const term of result) term.weekdayRates?.sort((a, b) => a.day - b.day);
    return result;
}

async function loadEmployeePayTerms(db, staffId, range, today) {
    const last = shiftDate(range.to, -1);
    const context = await loadPayrollConditionContext(db, [staffId], { from: range.from, to: last });
    const staff = context.staff.get(staffId);
    if (!staff) return [];
    const base = normalizeProfessionKey(staff.role_type);
    const employmentDate = value => value instanceof Date ? localDate(value) : value?.slice(0, 10);
    const hireDate = employmentDate(staff.hire_date);
    const from = [range.from, hireDate].filter(Boolean).sort().at(-1);
    const through = [range.to, employmentDate(staff.termination_date)].filter(Boolean).sort()[0];
    const roles = rolesForConditions(context, staffId, base);
    const conditions = roles.flatMap(role => collectStableTerms(context, staffId, role, from, through, today, hireDate));
    for (const item of context.exceptions.values()) {
        if (item.staffId !== staffId || item.state !== 'active' || item.workDate < from || item.workDate >= through) continue;
        const allowed = roles.some(role => role.profession === item.professionKey && role.purpose === item.purpose)
            || (item.purpose === 'additional' && item.professionKey === base);
        if (!allowed) continue;
        const resolved = resolvePayrollConditions(context, staffId, item.professionKey, item.workDate, item.purpose);
        if (resolved.rate > 0) conditions.push(projectTerm(resolved, item.purpose, item.workDate, item.workDate, today));
    }
    return conditions.sort((a, b) => a.from.localeCompare(b.from) || Number(a.oneDay) - Number(b.oneDay));
}

function savedEmployeePayTerms(rates) {
    return (rates || []).filter(rate => rate.profession && rate.rate != null && rate.unit).map(rate => ({
        profession: rate.profession,
        kind: rate.kind === 'additional' ? 'additional' : 'base',
        unit: rate.unit,
        rate: rate.rate,
        from: rate.date || rate.effectiveFrom || null,
        to: rate.date || rate.effectiveTo || null,
        oneDay: rate.oneDay === true,
        future: false
    }));
}

module.exports = { loadEmployeePayTerms, savedEmployeePayTerms };
