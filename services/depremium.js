'use strict';

const {
    acquirePayrollPeriodMutationLock,
    assertPayrollPeriodOpen,
    requirePayrollMonth
} = require('./hrPayrollPeriod');
const { ACTION_PERMISSION_BY_KEY } = require('../config/permissionRegistry');
const { activeStaffWhere } = require('./staffOperationalFilters');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

// A depremium lowers what an employee is paid. This module owns its whole path:
// waiting for approval -> applied or rejected -> voided with a reason.
// Salary effects of the chosen source are calculated in services/payroll.js.

const DEDUCTION_SOURCES = Object.freeze(['salary', 'premium']);
const DEPREMIUM_TYPES = Object.freeze(['penalty', 'deduction']);
const DEFAULT_REPEAT_WINDOW_DAYS = 90;
const APPROVE_CAPABILITY = 'payroll.adjustments.approve';

function depremiumError(statusCode, code, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    err.code = code;
    return err;
}

function cleanText(value, limit) {
    const text = String(value ?? '').replace(/\u0000/g, '').trim();
    return text ? text.slice(0, limit) : null;
}

function positiveInteger(value) {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text)) return null;
    const number = Number(text);
    // salary_adjustments.amount and every id here are INTEGER columns.
    return number > 0 && number <= 2147483647 ? number : null;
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

// The most specific choice wins: this record, then its template, then the business setting.
function resolveDeductionSource({ choice = null, template = null, settings = null } = {}) {
    return normalizeSource(choice)
        || normalizeSource(template?.deduction_source)
        || normalizeSource(settings?.defaultSource)
        || 'salary';
}

// ---- Settings ----------------------------------------------------------

function settingsKey(businessContext) {
    return `depremium_settings:${businessContext}`;
}

function uniqueIds(value) {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.map(positiveInteger).filter(Boolean))];
}

function readSettings(value) {
    let saved = {};
    if (value) {
        try {
            saved = JSON.parse(value) || {};
        } catch {
            // Guessing here could take money from the wrong place.
            throw depremiumError(500, 'DEPREMIUM_SETTINGS_UNREADABLE', 'Налаштування депреміювань пошкоджені. Збережіть їх заново.');
        }
    }
    return {
        defaultSource: normalizeSource(saved.defaultSource) || 'salary',
        repeatWindowDays: positiveInteger(saved.repeatWindowDays) || DEFAULT_REPEAT_WINDOW_DAYS,
        approverUserIds: uniqueIds(saved.approverUserIds),
        copyUserIds: uniqueIds(saved.copyUserIds),
        // Off until the owner turns it on: the employee gets nothing in Telegram.
        notifyEmployee: saved.notifyEmployee === true
    };
}

async function loadDepremiumSettings(db, businessContext) {
    const result = await db.query('SELECT value FROM settings WHERE key = $1', [settingsKey(businessContext)]);
    return readSettings(result.rows[0]?.value);
}

// For the settings screen: damaged settings open as defaults there, so they can be saved again.
async function loadEditableDepremiumSettings(db, businessContext) {
    try {
        return await loadDepremiumSettings(db, businessContext);
    } catch (err) {
        if (err.code === 'DEPREMIUM_SETTINGS_UNREADABLE') return readSettings(null);
        throw err;
    }
}

// Editing payroll rules is not enough to choose who approves and who gets messages about
// somebody's pay. Only a current approver or the owner changes these settings.
function mayChangePeople(settings, { userId, isOwner }) {
    return isOwner === true || settings.approverUserIds.includes(Number(userId));
}

async function saveDepremiumSettings(db, { businessContext, actor, input = {} }) {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [settingsKey(businessContext)]);
    const defaultSource = requireSourceOrEmpty(input.defaultSource);
    if (!defaultSource) throw depremiumError(400, 'DEPREMIUM_SOURCE_INVALID', 'Виберіть, звідки знімати: із зарплати чи з премії');
    const repeatWindowDays = positiveInteger(input.repeatWindowDays);
    if (!repeatWindowDays || repeatWindowDays > 366) {
        throw depremiumError(400, 'DEPREMIUM_WINDOW_INVALID', 'Строк повторності: від 1 до 366 днів');
    }
    const settings = {
        defaultSource,
        repeatWindowDays,
        approverUserIds: uniqueIds(input.approverUserIds),
        copyUserIds: uniqueIds(input.copyUserIds),
        notifyEmployee: input.notifyEmployee === true
    };
    const current = await loadEditableDepremiumSettings(db, businessContext);
    const samePeople = (before, after) => before.length === after.length && before.every(id => after.includes(id));
    const locked = !samePeople(current.approverUserIds, settings.approverUserIds)
        || !samePeople(current.copyUserIds, settings.copyUserIds)
        || current.notifyEmployee !== settings.notifyEmployee;
    if (locked && !mayChangePeople(current, { userId: actor?.id, isOwner: actor?.isOwner })) {
        throw depremiumError(403, 'DEPREMIUM_PEOPLE_LOCKED',
            'Змінити, хто погоджує й кому йдуть повідомлення, може лише той, хто погоджує зараз, або власник');
    }
    // Only newly added people are checked, so one dismissed person does not block other settings.
    const known = [...current.approverUserIds, ...current.copyUserIds];
    const added = [...settings.approverUserIds, ...settings.copyUserIds].filter(id => !known.includes(id));
    if (added.length) {
        const allowed = new Set((await listApproverCandidates(db)).map(person => Number(person.id)));
        if (!added.every(id => allowed.has(id))) {
            throw depremiumError(400, 'DEPREMIUM_PERSON_UNKNOWN', 'Вибрати можна лише активних людей, які мають право погоджувати');
        }
    }
    await db.query(
        `INSERT INTO settings (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [settingsKey(businessContext), JSON.stringify(settings)]
    );
    for (const [id, value] of Object.entries(input.templateSources || {})) {
        const templateId = positiveInteger(id);
        if (!templateId) throw depremiumError(400, 'DEPREMIUM_TEMPLATE_NOT_FOUND', 'Порушення не знайдено');
        await db.query(
            'UPDATE depremium_templates SET deduction_source = $1, updated_at = NOW() WHERE id = $2',
            [requireSourceOrEmpty(value), templateId]
        );
    }
    return settings;
}

// People who may be chosen as approvers or copy recipients. The right to approve
// itself is always checked by the capability on the route.
async function listApproverCandidates(db) {
    const roles = ACTION_PERMISSION_BY_KEY[APPROVE_CAPABILITY].defaultRoles;
    const result = await db.query(
        `SELECT id, COALESCE(NULLIF(name, ''), username) AS name FROM users
         WHERE is_active IS NOT FALSE AND (role = ANY($1::text[]) OR COALESCE(extra_roles, '{}') && $1::text[])
         ORDER BY 2`,
        [[...roles]]
    );
    return result.rows;
}

// ---- Record path --------------------------------------------------------

async function countRepeats(db, { staffId, template, violationDate, windowDays }) {
    // "Repeated lateness" templates point at the base violation: both are the same violation.
    const rootId = template.repeat_of_template_id || template.id;
    const result = await db.query(
        `SELECT COUNT(*)::int AS c FROM salary_adjustments sa
         JOIN depremium_templates dt ON dt.id = sa.template_id
         WHERE sa.staff_id = $1 AND sa.type IN ('penalty','deduction')
           AND COALESCE(sa.status, 'applied') = 'applied'
           AND (dt.id = $2 OR dt.repeat_of_template_id = $2)
           AND COALESCE(sa.violation_date, sa.created_at::date) BETWEEN $3::date - $4::int AND $3::date`,
        [staffId, rootId, violationDate, windowDays]
    );
    return Number(result.rows[0]?.c || 0);
}

function resolveAmount(rawAmount, template) {
    const empty = rawAmount === undefined || rawAmount === null || String(rawAmount).trim() === '';
    const templateAmount = template?.amount === null || template?.amount === undefined ? null : Number(template.amount);
    if (empty && templateAmount > 0) return Math.round(templateAmount);
    const amount = positiveInteger(rawAmount);
    if (!amount) throw depremiumError(400, 'DEPREMIUM_AMOUNT_INVALID', 'Впишіть суму в гривнях, більшу за 0');
    if (template && template.can_be_edited === false && templateAmount > 0 && amount !== Math.round(templateAmount)) {
        throw depremiumError(400, 'DEPREMIUM_AMOUNT_FIXED', 'Суму цього порушення змінювати не можна');
    }
    return amount;
}

async function writeJournal(db, { record, action, actor, payload }) {
    await db.query(
        `INSERT INTO discipline_actions_log (adjustment_id, staff_id, action_type, actor_username, actor_role, template_id, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [record.id, record.staff_id, action, actor.username, actor.role || null, record.template_id || null, JSON.stringify(payload)]
    );
}

async function createDepremium(client, { input = {}, type = 'penalty', businessContext, actor, now = new Date() }) {
    const staffId = positiveInteger(input.staff_id);
    const month = requirePayrollMonth(input.month);
    if (!staffId) throw depremiumError(400, 'DEPREMIUM_STAFF_REQUIRED', 'Виберіть працівника');
    if (!month) throw depremiumError(400, 'DEPREMIUM_MONTH_REQUIRED', 'Виберіть місяць');
    const violationDate = String(input.violation_date || '').trim();
    if (!isRealDate(violationDate)) throw depremiumError(400, 'DEPREMIUM_DATE_REQUIRED', 'Вкажіть дату порушення');
    if (violationDate > kyivToday(now)) throw depremiumError(400, 'DEPREMIUM_DATE_FUTURE', 'Дата порушення не може бути в майбутньому');
    const choice = requireSourceOrEmpty(input.deduction_source);
    const eventKey = cleanText(input.event_key, 160);

    await acquirePayrollPeriodMutationLock(client, month);
    await assertPayrollPeriodOpen(month, client);
    const staff = await client.query('SELECT id, name FROM staff WHERE id = $1 FOR UPDATE', [staffId]);
    if (!staff.rows[0]) throw depremiumError(404, 'DEPREMIUM_STAFF_NOT_FOUND', 'Працівника не знайдено');

    if (eventKey) {
        const existing = await client.query(
            `SELECT * FROM salary_adjustments WHERE event_key = $1 AND status IN ('pending_review', 'applied')`,
            [eventKey]
        );
        if (existing.rows[0]) return { record: existing.rows[0], staff: staff.rows[0], duplicate: true };
    }

    const settings = await loadDepremiumSettings(client, businessContext);
    let template = null;
    if (input.template_id !== undefined && input.template_id !== null && input.template_id !== '') {
        const found = await client.query(
            'SELECT * FROM depremium_templates WHERE id = $1 AND active = true',
            [positiveInteger(input.template_id)]
        );
        template = found.rows[0];
        if (!template) throw depremiumError(400, 'DEPREMIUM_TEMPLATE_NOT_FOUND', 'Порушення не знайдено');
    }
    const amount = resolveAmount(input.amount, template);
    const reason = template ? template.official_reason : cleanText(input.reason, 500);
    if (!reason) throw depremiumError(400, 'DEPREMIUM_REASON_REQUIRED', 'Напишіть причину депреміювання');
    const source = resolveDeductionSource({ choice, template, settings });
    const repeatIndex = template
        ? await countRepeats(client, { staffId, template, violationDate, windowDays: settings.repeatWindowDays }) + 1
        : 0;

    const inserted = await client.query(
        `INSERT INTO salary_adjustments (staff_id, month, type, amount, reason, created_by,
         template_id, rule_code, discipline_category, severity, repeat_index, decision_mode, status,
         violation_date, evidence_note, evidence_url, deduction_source, event_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending_review',$13,$14,$15,$16,$17) RETURNING *`,
        [staffId, month, type, amount, reason, actor.username,
            template?.id || null, template?.code || null, template?.discipline_category || null, template?.severity || null,
            repeatIndex, template ? 'template' : 'custom',
            violationDate, cleanText(input.evidence_note, 1000), cleanText(input.evidence_url, 500), source, eventKey]
    );
    const record = inserted.rows[0];
    await writeJournal(client, {
        record, action: 'create', actor,
        payload: { type, amount, reason, severity: record.severity, repeatIndex, needsReview: true, violationDate, deductionSource: source }
    });
    return { record, staff: staff.rows[0], settings, duplicate: false };
}

async function lockRecord(client, id) {
    const recordId = positiveInteger(id);
    const probe = recordId
        ? await client.query('SELECT id, month FROM salary_adjustments WHERE id = $1', [recordId])
        : { rows: [] };
    if (!probe.rows[0]) throw depremiumError(404, 'DEPREMIUM_NOT_FOUND', 'Депреміювання не знайдено');
    // Same order as every payroll write: the month first, then the row.
    await acquirePayrollPeriodMutationLock(client, probe.rows[0].month);
    const current = await client.query(
        `SELECT sa.*, s.name AS staff_name FROM salary_adjustments sa
         JOIN staff s ON s.id = sa.staff_id WHERE sa.id = $1 FOR UPDATE OF sa`,
        [recordId]
    );
    const record = current.rows[0];
    if (!record || !DEPREMIUM_TYPES.includes(record.type)) {
        throw depremiumError(404, 'DEPREMIUM_NOT_FOUND', 'Депреміювання не знайдено');
    }
    await assertPayrollPeriodOpen(record.month, client);
    return record;
}

// Narrows the capability, never grants it: the route has already checked the right to approve.
async function assertMayDecide(client, { record, settings, actor }) {
    const chosen = settings.approverUserIds;
    if (!chosen.length) {
        throw depremiumError(409, 'DEPREMIUM_APPROVER_NOT_CHOSEN', 'Спершу виберіть у налаштуваннях, хто погоджує депреміювання');
    }
    if (!chosen.includes(Number(actor.id))) {
        throw depremiumError(403, 'DEPREMIUM_APPROVER_ONLY', 'Депреміювання погоджує інша людина. Її вибрано в налаштуваннях.');
    }
    const ownCard = await client.query(
        'SELECT 1 FROM employee_profiles WHERE user_id = $1 AND staff_id = $2 AND is_active IS TRUE LIMIT 1',
        [actor.id, record.staff_id]
    );
    if (ownCard.rows.length) {
        throw depremiumError(403, 'DEPREMIUM_OWN_CARD', 'Це депреміювання стосується вас. Рішення має прийняти інша людина.');
    }
}

async function decideDepremium(client, { id, decision, reason, businessContext, actor }) {
    const record = await lockRecord(client, id);
    if (record.status !== 'pending_review') {
        throw depremiumError(409, 'DEPREMIUM_ALREADY_DECIDED', 'Це депреміювання вже погодили, відхилили або скасували');
    }
    const settings = await loadDepremiumSettings(client, businessContext);
    await assertMayDecide(client, { record, settings, actor });
    const approved = decision === 'approve';
    const note = cleanText(reason, 500);
    if (!approved && !note) throw depremiumError(400, 'DEPREMIUM_REJECT_REASON_REQUIRED', 'Напишіть, чому відхиляєте');
    const result = await client.query(
        `UPDATE salary_adjustments
         SET status = $1, approved_by = $2, approved_at = NOW(), void_reason = $3
         WHERE id = $4 RETURNING *`,
        [approved ? 'applied' : 'rejected', actor.username, approved ? null : note, record.id]
    );
    await writeJournal(client, { record, action: approved ? 'approve' : 'reject', actor, payload: approved ? {} : { reason: note } });
    return { record: result.rows[0], staff: { id: record.staff_id, name: record.staff_name }, settings };
}

async function voidDepremium(client, { id, reason, businessContext, actor }) {
    const note = cleanText(reason, 500);
    if (!note) throw depremiumError(400, 'DEPREMIUM_VOID_REASON_REQUIRED', 'Напишіть, чому скасовуєте');
    const record = await lockRecord(client, id);
    if ((record.status || 'applied') !== 'applied') {
        throw depremiumError(409, 'DEPREMIUM_NOT_APPLIED', 'Скасувати можна тільки застосоване депреміювання');
    }
    const settings = await loadDepremiumSettings(client, businessContext);
    await assertMayDecide(client, { record, settings, actor });
    const result = await client.query(
        `UPDATE salary_adjustments
         SET status = 'voided', void_reason = $1, voided_by = $2, voided_at = NOW()
         WHERE id = $3 RETURNING *`,
        [note, actor.username, record.id]
    );
    await writeJournal(client, { record, action: 'void', actor, payload: { reason: note, previousStatus: 'applied', type: record.type } });
    return { record: result.rows[0], staff: { id: record.staff_id, name: record.staff_name }, settings };
}

async function listDepremiums(db, { month, status = null, staffId = null, limit = 200 } = {}) {
    const params = [];
    const where = ["(sa.type = 'penalty' OR (sa.type = 'deduction' AND (sa.template_id IS NOT NULL OR sa.status = 'pending_review')))"];
    const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
    if (month) add('sa.month = ?', month);
    if (staffId) add('sa.staff_id = ?', staffId);
    if (status) add("COALESCE(sa.status, 'applied') = ?", status);
    params.push(limit);
    const result = await db.query(
        `SELECT sa.id, sa.staff_id, s.name AS staff_name, sa.month, sa.amount, sa.reason,
                COALESCE(sa.status, 'applied') AS status, COALESCE(sa.deduction_source, 'salary') AS deduction_source,
                to_char(sa.violation_date, 'YYYY-MM-DD') AS violation_date, sa.repeat_index, sa.severity,
                sa.evidence_note, sa.evidence_url, sa.created_by, sa.created_at,
                sa.approved_by, sa.approved_at, sa.voided_by, sa.voided_at, sa.void_reason
         FROM salary_adjustments sa JOIN staff s ON s.id = sa.staff_id
         WHERE ${where.join(' AND ')}
         ORDER BY (sa.status = 'pending_review') DESC, sa.created_at DESC, sa.id DESC LIMIT $${params.length}`,
        params
    );
    return result.rows;
}

// The staff table holds Park employees only; the route admits only the Park business.
async function listDepremiumStaff(db) {
    const result = await db.query(`SELECT s.id, s.name FROM staff s WHERE ${activeStaffWhere('s')} ORDER BY s.name, s.id`);
    return result.rows;
}

// A report generated before the decision keeps its old sum until it is calculated again.
async function payrollReportExists(db, { staffId, month }) {
    const result = await db.query(
        'SELECT 1 FROM payroll_reports WHERE staff_id = $1 AND period_month = $2 AND voided_at IS NULL', [staffId, month]);
    return result.rows.length > 0;
}

// ---- Messages -----------------------------------------------------------

const SOURCE_LABELS = Object.freeze({ salary: 'із зарплати', premium: 'з премії' });

function depremiumMessage(kind, { record, staff }) {
    const heads = {
        pending: '📋 Депреміювання чекає на погодження',
        approved: '📋 Депреміювання погоджено',
        rejected: '📋 Депреміювання відхилено',
        voided: '📋 Депреміювання скасовано'
    };
    return [
        heads[kind],
        `Працівник: ${staff.name}`,
        `Сума: ${record.amount} ₴, ${SOURCE_LABELS[record.deduction_source || 'salary']}`,
        `Причина: ${record.reason}`,
        record.repeat_index > 1 ? `Це ${record.repeat_index}-й випадок` : null,
        ['rejected', 'voided'].includes(kind) && record.void_reason ? `Чому: ${record.void_reason}` : null
    ].filter(Boolean).join('\n');
}

// Sent after commit: a failed message must not undo the decision.
async function notifyDepremium(db, { kind, record, staff, settings, sendTelegramMessage, log }) {
    const sendTo = async (chatId, text) => {
        if (!chatId) return;
        try {
            await sendTelegramMessage(chatId, text, { company: DEFAULT_BUSINESS_CONTEXT });
        } catch (err) {
            log.warn('Depremium message failed:', err.message);
        }
    };
    try {
        const text = depremiumMessage(kind, { record, staff });
        const ids = [...new Set([...(kind === 'pending' ? settings.approverUserIds : []), ...settings.copyUserIds])];
        // Somebody who has lost the role since being chosen gets nothing about other people's pay.
        const people = await db.query(
            `SELECT DISTINCT telegram_chat_id FROM users
             WHERE is_active IS NOT FALSE AND telegram_chat_id IS NOT NULL AND id = ANY($1::int[])
               AND (role = ANY($2::text[]) OR COALESCE(extra_roles, '{}') && $2::text[])`,
            [ids, [...ACTION_PERMISSION_BY_KEY[APPROVE_CAPABILITY].defaultRoles]]
        );
        for (const person of people.rows) await sendTo(person.telegram_chat_id, text);
        if (settings.notifyEmployee && (kind === 'approved' || kind === 'voided')) {
            const own = await db.query('SELECT telegram_id FROM staff WHERE id = $1', [record.staff_id]);
            await sendTo(own.rows[0]?.telegram_id, text);
        }
    } catch (err) {
        log.warn('Depremium notify failed:', err.message);
    }
}

module.exports = {
    DEDUCTION_SOURCES,
    createDepremium,
    decideDepremium,
    depremiumMessage,
    listApproverCandidates,
    listDepremiumStaff,
    listDepremiums,
    loadDepremiumSettings,
    loadEditableDepremiumSettings,
    mayChangePeople,
    payrollReportExists,
    notifyDepremium,
    resolveDeductionSource,
    saveDepremiumSettings,
    voidDepremium
};
