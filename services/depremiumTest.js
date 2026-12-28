'use strict';

const { assertPayrollPeriodOpen, requirePayrollMonth } = require('./hrPayrollPeriod');
const { getEmployeePayrollPreview } = require('./payroll');
const { activeStaffWhere } = require('./staffOperationalFilters');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

// Depremium in test mode. The whole path can be tried (record -> approval -> cancellation)
// and its effect on the month is calculated and shown, but nothing here writes to a payroll
// table or sends a message: records live only in depremium_test_records.
// Making it real is a separate, owner-approved change.

const DEDUCTION_SOURCES = Object.freeze(['salary', 'premium']);
const DEFAULT_REPEAT_WINDOW_DAYS = 90;
// The staff and payroll tables hold Park employees only and have no company column.
const OWNER_CONTEXT = DEFAULT_BUSINESS_CONTEXT;

function depremiumError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

function requireOwnerContext(businessContext) {
    if (businessContext !== OWNER_CONTEXT) {
        throw depremiumError(403, 'DEPREMIUM_TEST_OTHER_BUSINESS', 'Депреміювання доступне лише в кабінеті Парку');
    }
}

function cleanText(value, limit) {
    const text = String(value ?? '').replace(/\u0000/g, '').trim();
    return text ? text.slice(0, limit) : null;
}

function positiveInteger(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text)) return null;
    const number = Number(text);
    // The amount and every id here are INTEGER columns.
    return number > 0 && number <= 2147483647 ? number : null;
}

function requireMonth(value) {
    const month = requirePayrollMonth(value);
    if (!month) throw depremiumError(400, 'DEPREMIUM_MONTH_REQUIRED', 'Виберіть місяць');
    return month;
}

function isRealDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function kyivToday(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(now);
}

function normalizeSource(value) {
    return DEDUCTION_SOURCES.includes(value) ? value : null;
}

function requireSourceOrEmpty(value) {
    if (value === undefined || value === null || value === '') return null;
    const source = normalizeSource(value);
    if (!source) throw depremiumError(400, 'DEPREMIUM_SOURCE_INVALID', 'Виберіть, звідки знімати: із зарплати чи з премії');
    return source;
}

// The most specific choice wins: this record, then its violation, then the general setting.
function resolveDeductionSource({ choice = null, templateId = null, settings = null } = {}) {
    return normalizeSource(choice)
        || normalizeSource(settings?.templateSources?.[templateId])
        || normalizeSource(settings?.defaultSource)
        || 'salary';
}

// ---- Effect on the month -------------------------------------------------

// "From premium" is taken from the month's bonuses first (never from tips);
// what they do not cover is taken from the salary.
function calculateEffect({ currentNet, premiumAvailable, fromSalary = 0, fromPremium = 0 }) {
    const premiumTaken = Math.min(fromPremium, Math.max(premiumAvailable, 0));
    const salaryTaken = fromSalary + fromPremium - premiumTaken;
    const testNet = Math.round((currentNet - premiumTaken - salaryTaken) * 100) / 100;
    return { currentNet, premiumAvailable, premiumTaken, salaryTaken, testNet };
}

async function loadEffects(db, { month, records }) {
    const people = new Map();
    for (const record of records.filter(item => item.status === 'applied')) {
        const person = people.get(record.staff_id) || { staffId: record.staff_id, staffName: record.staff_name, salary: 0, premium: 0 };
        person[record.deduction_source] += Number(record.amount);
        people.set(record.staff_id, person);
    }
    if (!people.size) return [];
    // The same applied HR bonuses that services/payroll.js counts as bonuses, without tips.
    const bonuses = await db.query(
        `SELECT staff_id, SUM(amount)::numeric AS total FROM salary_adjustments
         WHERE month = $1 AND staff_id = ANY($2::int[]) AND type IN ('bonus', 'kpi_bonus')
           AND COALESCE(status, 'applied') = 'applied'
         GROUP BY staff_id`,
        [month, [...people.keys()]]
    );
    const bonusByStaff = new Map(bonuses.rows.map(row => [Number(row.staff_id), Number(row.total)]));
    const effects = [];
    for (const person of people.values()) {
        const payroll = await getEmployeePayrollPreview(Number(person.staffId), month, db);
        effects.push({
            staffId: person.staffId,
            staffName: person.staffName,
            // The employee may be outside this month's payroll (a freelancer, a later hire).
            inPayroll: Boolean(payroll),
            incomplete: Boolean(payroll?.payrollBlockingIssues?.length),
            ...calculateEffect({
                currentNet: Number(payroll?.netAmount || 0),
                premiumAvailable: bonusByStaff.get(Number(person.staffId)) || 0,
                fromSalary: person.salary,
                fromPremium: person.premium
            })
        });
    }
    return effects.sort((a, b) => String(a.staffName).localeCompare(String(b.staffName), 'uk'));
}

// ---- Settings ------------------------------------------------------------

const SETTINGS_KEY = `depremium_test_settings:${OWNER_CONTEXT}`;

async function loadSettings(db) {
    const result = await db.query('SELECT value FROM settings WHERE key = $1', [SETTINGS_KEY]);
    let saved = {};
    if (result.rows[0]?.value) {
        try {
            saved = JSON.parse(result.rows[0].value) || {};
        } catch {
            // Guessing here would show a wrong source as if it had been chosen.
            throw depremiumError(409, 'DEPREMIUM_SETTINGS_UNREADABLE', 'Налаштування депреміювань пошкоджені. Збережіть їх заново.');
        }
    }
    return {
        defaultSource: normalizeSource(saved.defaultSource) || 'salary',
        repeatWindowDays: positiveInteger(saved.repeatWindowDays) || DEFAULT_REPEAT_WINDOW_DAYS,
        templateSources: Object.fromEntries(Object.entries(saved.templateSources || {})
            .filter(([id, source]) => positiveInteger(id) && normalizeSource(source)))
    };
}

async function saveSettings(db, { businessContext, input = {} }) {
    requireOwnerContext(businessContext);
    const defaultSource = requireSourceOrEmpty(input.defaultSource);
    if (!defaultSource) throw depremiumError(400, 'DEPREMIUM_SOURCE_INVALID', 'Виберіть, звідки знімати: із зарплати чи з премії');
    const repeatWindowDays = positiveInteger(input.repeatWindowDays);
    if (!repeatWindowDays || repeatWindowDays > 366) {
        throw depremiumError(400, 'DEPREMIUM_WINDOW_INVALID', 'Строк повторності: від 1 до 366 днів');
    }
    const templateSources = {};
    for (const [id, value] of Object.entries(input.templateSources || {})) {
        const templateId = positiveInteger(id);
        if (!templateId) throw depremiumError(400, 'DEPREMIUM_TEMPLATE_NOT_FOUND', 'Порушення не знайдено');
        const source = requireSourceOrEmpty(value);
        if (source) templateSources[templateId] = source;
    }
    const settings = { defaultSource, repeatWindowDays, templateSources };
    await db.query(
        `INSERT INTO settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [SETTINGS_KEY, JSON.stringify(settings)]
    );
    return settings;
}

// ---- Records -------------------------------------------------------------

async function listRecords(db, month) {
    const result = await db.query(
        `SELECT r.id, r.staff_id, s.name AS staff_name, r.month, r.amount, r.reason, r.status, r.deduction_source,
                to_char(r.violation_date, 'YYYY-MM-DD') AS violation_date, r.repeat_index,
                r.evidence_note, r.evidence_url, r.created_by, r.created_at, r.decided_by, r.decided_at,
                r.rule_note, r.voided_by, r.voided_at, r.void_reason
         FROM depremium_test_records r JOIN staff s ON s.id = r.staff_id
         WHERE r.business_context = $1 AND r.month = $2
         ORDER BY (r.status = 'pending_review') DESC, r.created_at DESC, r.id DESC`,
        [OWNER_CONTEXT, month]
    );
    return result.rows;
}

async function loadWorkspace(db, { businessContext, month: rawMonth }) {
    requireOwnerContext(businessContext);
    const month = requireMonth(rawMonth);
    const records = await listRecords(db, month);
    const effects = await loadEffects(db, { month, records });
    const settings = await loadSettings(db).catch(err => {
        if (err.code === 'DEPREMIUM_SETTINGS_UNREADABLE') return null;
        throw err;
    });
    const templates = await db.query(
        `SELECT id, title, official_reason, amount, discipline_category, can_be_edited
         FROM depremium_templates WHERE active = true ORDER BY sort_order, id`
    );
    const staff = await db.query(`SELECT s.id, s.name FROM staff s WHERE ${activeStaffWhere('s')} ORDER BY s.name, s.id`);
    return { testMode: true, month, records, effects, settings, templates: templates.rows, staff: staff.rows };
}

async function countRepeats(db, { staffId, template, violationDate, windowDays }) {
    // "Repeated lateness" points at the base violation: both are the same violation.
    const rootId = template.repeat_of_template_id || template.id;
    const result = await db.query(
        `SELECT COUNT(*)::int AS c FROM depremium_test_records r
         JOIN depremium_templates dt ON dt.id = r.template_id
         WHERE r.business_context = $1 AND r.staff_id = $2 AND r.status = 'applied'
           AND (dt.id = $3 OR dt.repeat_of_template_id = $3)
           AND r.violation_date BETWEEN $4::date - $5::int AND $4::date`,
        [OWNER_CONTEXT, staffId, rootId, violationDate, windowDays]
    );
    return Number(result.rows[0]?.c || 0);
}

function resolveAmount(rawAmount, template) {
    const empty = rawAmount === undefined || rawAmount === null || String(rawAmount).trim() === '';
    const templateAmount = Number(template?.amount || 0);
    if (empty && templateAmount > 0) return Math.round(templateAmount);
    const amount = positiveInteger(rawAmount);
    if (!amount) throw depremiumError(400, 'DEPREMIUM_AMOUNT_INVALID', 'Впишіть суму в гривнях, більшу за 0');
    if (template?.can_be_edited === false && templateAmount > 0 && amount !== Math.round(templateAmount)) {
        throw depremiumError(400, 'DEPREMIUM_AMOUNT_FIXED', 'Суму цього порушення змінювати не можна');
    }
    return amount;
}

async function createRecord(db, { input = {}, businessContext, actor, now = new Date() }) {
    requireOwnerContext(businessContext);
    const staffId = positiveInteger(input.staff_id);
    if (!staffId) throw depremiumError(400, 'DEPREMIUM_STAFF_REQUIRED', 'Виберіть працівника');
    const month = requireMonth(input.month);
    const violationDate = String(input.violation_date || '').trim();
    if (!isRealDate(violationDate)) throw depremiumError(400, 'DEPREMIUM_DATE_REQUIRED', 'Вкажіть дату порушення');
    if (violationDate > kyivToday(now)) throw depremiumError(400, 'DEPREMIUM_DATE_FUTURE', 'Дата порушення не може бути в майбутньому');
    const choice = requireSourceOrEmpty(input.deduction_source);
    const evidenceUrl = cleanText(input.evidence_url, 500);
    if (evidenceUrl && !/^https?:\/\//i.test(evidenceUrl)) {
        throw depremiumError(400, 'DEPREMIUM_LINK_INVALID', 'Посилання має починатися з https://');
    }
    // A closed month refuses the record exactly as the live path would; the period itself is only read.
    await assertPayrollPeriodOpen(month, db);
    const staff = await db.query(`SELECT s.id FROM staff s WHERE s.id = $1 AND ${activeStaffWhere('s')}`, [staffId]);
    if (!staff.rows[0]) throw depremiumError(404, 'DEPREMIUM_STAFF_NOT_FOUND', 'Працівника не знайдено');

    const settings = await loadSettings(db);
    let template = null;
    if (input.template_id !== undefined && input.template_id !== null && input.template_id !== '') {
        const found = await db.query(
            'SELECT * FROM depremium_templates WHERE id = $1 AND active = true',
            [positiveInteger(input.template_id)]
        );
        template = found.rows[0];
        if (!template) throw depremiumError(400, 'DEPREMIUM_TEMPLATE_NOT_FOUND', 'Порушення не знайдено');
    }
    const amount = resolveAmount(input.amount, template);
    const reason = template ? template.official_reason : cleanText(input.reason, 500);
    if (!reason) throw depremiumError(400, 'DEPREMIUM_REASON_REQUIRED', 'Напишіть причину депреміювання');
    const repeatIndex = template
        ? await countRepeats(db, { staffId, template, violationDate, windowDays: settings.repeatWindowDays }) + 1
        : 0;
    const eventKey = cleanText(input.event_key, 160);
    const inserted = await db.query(
        `INSERT INTO depremium_test_records (business_context, staff_id, month, amount, reason, template_id,
             violation_date, evidence_note, evidence_url, deduction_source, repeat_index, event_key, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (business_context, event_key)
             WHERE event_key IS NOT NULL AND status IN ('pending_review', 'applied') DO NOTHING
         RETURNING *`,
        [OWNER_CONTEXT, staffId, month, amount, reason, template?.id || null, violationDate,
            cleanText(input.evidence_note, 1000), evidenceUrl,
            resolveDeductionSource({ choice, templateId: template?.id, settings }), repeatIndex, eventKey, actor.username]
    );
    if (inserted.rows[0]) return inserted.rows[0];
    // The same form was sent twice: return the record it has already made.
    const existing = await db.query(
        `SELECT * FROM depremium_test_records
         WHERE business_context = $1 AND event_key = $2 AND status IN ('pending_review', 'applied')`,
        [OWNER_CONTEXT, eventKey]
    );
    if (!existing.rows[0]) throw depremiumError(409, 'DEPREMIUM_RETRY', 'Запис щойно змінили. Спробуйте ще раз.');
    return existing.rows[0];
}

// The live path will demand another person here. In the trial one person must be able to walk
// the whole path, so the broken rule is remembered and shown instead of stopping the test.
async function brokenLiveRule(db, { record, actor }) {
    const ownCard = await db.query(
        'SELECT 1 FROM employee_profiles WHERE user_id = $1 AND staff_id = $2 AND is_active IS TRUE LIMIT 1',
        [actor.id, record.staff_id]
    );
    if (ownCard.rows.length) return 'own_card';
    return record.created_by.toLowerCase() === actor.username.toLowerCase() ? 'self_approval' : null;
}

const DECISIONS = Object.freeze({
    approve: { from: 'pending_review', to: 'applied' },
    reject: { from: 'pending_review', to: 'rejected', reasonRequired: 'Напишіть, чому відхиляєте' },
    void: { from: 'applied', to: 'voided', reasonRequired: 'Напишіть, чому скасовуєте' }
});

async function decideRecord(db, { id, decision, reason, businessContext, actor }) {
    requireOwnerContext(businessContext);
    const step = Object.hasOwn(DECISIONS, decision) ? DECISIONS[decision] : null;
    const recordId = positiveInteger(id);
    const found = step && recordId ? await db.query(
        'SELECT * FROM depremium_test_records WHERE id = $1 AND business_context = $2',
        [recordId, OWNER_CONTEXT]
    ) : { rows: [] };
    const record = found.rows[0];
    if (!record) throw depremiumError(404, 'DEPREMIUM_NOT_FOUND', 'Тестове депреміювання не знайдено');
    const note = cleanText(reason, 500);
    if (step.reasonRequired && !note) throw depremiumError(400, 'DEPREMIUM_DECISION_REASON_REQUIRED', step.reasonRequired);
    await assertPayrollPeriodOpen(record.month, db);
    // The expected status in WHERE leaves exactly one winner of two simultaneous decisions.
    const result = decision === 'void'
        ? await db.query(
            `UPDATE depremium_test_records SET status = $1, voided_by = $2, voided_at = NOW(), void_reason = $3
             WHERE id = $4 AND status = $5 RETURNING *`,
            [step.to, actor.username, note, recordId, step.from]
        )
        : await db.query(
            `UPDATE depremium_test_records SET status = $1, decided_by = $2, decided_at = NOW(), void_reason = $3, rule_note = $6
             WHERE id = $4 AND status = $5 RETURNING *`,
            [step.to, actor.username, decision === 'reject' ? note : null, recordId, step.from,
                await brokenLiveRule(db, { record, actor })]
        );
    if (!result.rows[0]) {
        throw depremiumError(409, 'DEPREMIUM_ALREADY_DECIDED', 'Стан цього запису вже змінився. Оновіть сторінку.');
    }
    return result.rows[0];
}

module.exports = {
    calculateEffect,
    createRecord,
    decideRecord,
    loadSettings,
    loadWorkspace,
    resolveDeductionSource,
    saveSettings
};
