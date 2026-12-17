'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { PARK_SCHEDULE_RESPONSIBILITIES } = require('./parkScheduleResponsibilities');

// The stored rule for the recurring «Виставити графік» task: when each half-month task is created,
// its deadline, and which groups each owner fills in. It decides only who gets the task and what blocks
// completion; schedule edit rights still come from the permission registry.
const OWNER_TITLES = Object.freeze({
    senior_manager: 'Старший менеджер',
    senior_instructor: 'Адміністратор ігрових зон',
    art_director: 'Арт-директор',
    admin: 'Адміністратор',
    head_chef: 'Старший кухар'
});

// The default rule; stored on the first save. Tests keep it in step with the responsibility map.
const DEFAULT_PARK_SCHEDULE_GROUPS = Object.freeze([
    ['managers', 'менеджери', 'senior_manager', ['manager', 'senior_manager']],
    ['trampoline', 'батутисти', 'senior_instructor', ['trampoline_instructor', 'senior_instructor', 'instructor', 'senior_trampoline']],
    ['animators', 'аніматори', 'art_director', ['animator', 'host']],
    ['dishwash', 'мийка', 'admin', ['dishwasher', 'dishwash']],
    ['cleaning', 'господарочки', 'admin', ['cleaner', 'cleaning']],
    ['waiters', 'офіціанти', 'admin', ['waiter']],
    ['bar', 'бар', 'admin', ['barista', 'bartender']],
    ['middle_cash', 'середня каса', 'admin', [], 'середня каса'],
    ['wardrobe', 'гардероб', 'admin', ['wardrobe']],
    ['technical', 'технічний директор', 'admin', ['maintenance', 'technical_director', 'tech_director']],
    ['kitchen', 'кухня і піца', 'head_chef', ['cook', 'head_chef', 'head_cook', 'pizzaiolo']]
].map(([key, label, ownerProfession, professions, receptionPosition = null], index) => Object.freeze({
    key, label, ownerProfession, professions: Object.freeze(professions), receptionPosition,
    required: true, enabled: true, sortOrder: (index + 1) * 10
})));

const DEFAULT_PARK_SCHEDULE_RULE = Object.freeze({
    enabled: true,
    firstHalf: Object.freeze({ createDay: 21, dueDay: null }),
    secondHalf: Object.freeze({ createDay: 4, dueDay: 15 }),
    dueTime: '23:59',
    groups: DEFAULT_PARK_SCHEDULE_GROUPS
});

function ruleError(message, code = 'PARK_SCHEDULE_RULE_INVALID', statusCode = 400) {
    return Object.assign(new Error(message), { statusCode, code });
}

function rowToRule(rule, groups) {
    return {
        businessContext: rule.business_context,
        enabled: rule.enabled !== false,
        firstHalf: { createDay: Number(rule.first_half_create_day),
            dueDay: rule.first_half_due_day == null ? null : Number(rule.first_half_due_day) },
        secondHalf: { createDay: Number(rule.second_half_create_day), dueDay: Number(rule.second_half_due_day) },
        dueTime: String(rule.due_time).slice(0, 5),
        updatedAt: rule.updated_at ? new Date(rule.updated_at).toISOString() : null,
        updatedByUserId: rule.updated_by_user_id ?? null,
        groups: groups.map(group => ({
            key: group.group_key,
            label: group.label,
            ownerProfession: group.owner_profession,
            professions: [...(group.professions || [])],
            receptionPosition: group.reception_position || null,
            required: group.required !== false,
            enabled: group.enabled !== false,
            sortOrder: Number(group.sort_order) || 0
        }))
    };
}

async function loadParkScheduleRule(db, context = DEFAULT_BUSINESS_CONTEXT, { lock = false } = {}) {
    const { rows: [rule] } = await db.query(
        'SELECT * FROM park_schedule_task_rule WHERE business_context = $1' + (lock ? ' FOR UPDATE' : ''), [context]);
    if (!rule) return context === DEFAULT_BUSINESS_CONTEXT ? defaultRule(context) : null;
    const { rows: groups } = await db.query(
        'SELECT * FROM park_schedule_task_rule_groups WHERE business_context = $1 ORDER BY sort_order, group_key', [context]);
    return rowToRule(rule, groups);
}

// Until the owner first saves, the rule lives only in code: reading never writes, and with no
// stored groups park_schedule_filled() keeps each task's own evidence scope, which is the same answer.
function defaultRule(context) {
    return {
        businessContext: context,
        enabled: DEFAULT_PARK_SCHEDULE_RULE.enabled,
        firstHalf: { ...DEFAULT_PARK_SCHEDULE_RULE.firstHalf },
        secondHalf: { ...DEFAULT_PARK_SCHEDULE_RULE.secondHalf },
        dueTime: DEFAULT_PARK_SCHEDULE_RULE.dueTime,
        updatedAt: null,
        updatedByUserId: null,
        groups: DEFAULT_PARK_SCHEDULE_GROUPS.map(group => ({ ...group, professions: [...group.professions] }))
    };
}

// Stores the default rule once, inside the save transaction; a concurrent save keeps the first copy.
async function ensureDefaultParkScheduleRule(db, context = DEFAULT_BUSINESS_CONTEXT) {
    if (context !== DEFAULT_BUSINESS_CONTEXT) return false;
    const rule = DEFAULT_PARK_SCHEDULE_RULE;
    const { rowCount } = await db.query(
        `INSERT INTO park_schedule_task_rule
            (business_context, enabled, first_half_create_day, first_half_due_day, second_half_create_day,
             second_half_due_day, due_time)
         VALUES ($1, $2, $3, $4, $5, $6, $7::time)
         ON CONFLICT (business_context) DO NOTHING`,
        [context, rule.enabled, rule.firstHalf.createDay, rule.firstHalf.dueDay, rule.secondHalf.createDay,
            rule.secondHalf.dueDay, rule.dueTime]
    );
    if (!rowCount) return false;
    const groups = DEFAULT_PARK_SCHEDULE_GROUPS;
    await db.query(
        `INSERT INTO park_schedule_task_rule_groups
            (business_context, group_key, label, owner_profession, professions, reception_position,
             required, enabled, sort_order)
         SELECT $1, g.group_key, g.label, g.owner_profession,
                ARRAY(SELECT jsonb_array_elements_text(g.professions)), g.reception_position,
                g.required, g.enabled, g.sort_order
         FROM jsonb_to_recordset($2::jsonb) AS g(group_key text, label text, owner_profession text,
              professions jsonb, reception_position text, required boolean, enabled boolean, sort_order smallint)
         ON CONFLICT (business_context, group_key) DO NOTHING`,
        [context, JSON.stringify(groups.map(group => ({ group_key: group.key, label: group.label,
            owner_profession: group.ownerProfession, professions: group.professions,
            reception_position: group.receptionPosition, required: group.required, enabled: group.enabled,
            sort_order: group.sortOrder })))]
    );
    return true;
}

function lastDayOfMonth(year, monthIndex) {
    return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

// The first-half deadline falls in the month before the period; NULL means that month's last day.
function firstHalfDueDay(rule, year, monthIndex) {
    const last = lastDayOfMonth(year, monthIndex);
    return rule.firstHalf.dueDay == null ? last : Math.min(rule.firstHalf.dueDay, last);
}

// Groups of every owner: a profession counts for the task only in an enabled required group.
function ownerScopes(rule) {
    const scopes = new Map();
    for (const group of rule?.groups || []) {
        if (!group.enabled) continue;
        if (!scopes.has(group.ownerProfession)) {
            scopes.set(group.ownerProfession, { owner: group.ownerProfession, labels: [], requiredLabels: [],
                optionalLabels: [], professions: [], receptionPosition: null });
        }
        const scope = scopes.get(group.ownerProfession);
        scope.labels.push(group.label);
        if (!group.required) {
            scope.optionalLabels.push(group.label);
            continue;
        }
        scope.requiredLabels.push(group.label);
        for (const profession of group.professions) {
            if (!scope.professions.includes(profession)) scope.professions.push(profession);
        }
        if (group.receptionPosition && !scope.receptionPosition) scope.receptionPosition = group.receptionPosition;
    }
    for (const scope of scopes.values()) scope.label = scope.labels.join(', ');
    return scopes;
}

function intInRange(value, min, max, message) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) throw ruleError(message);
    return number;
}

function normalizeRuleInput(input, current) {
    if (!input || typeof input !== 'object') throw ruleError('Немає налаштувань для збереження.');
    const firstCreate = intInRange(input.firstHalf?.createDay, 1, 28,
        'День створення задачі на 1–15 число має бути від 1 до 28.');
    const rawFirstDue = input.firstHalf?.dueDay;
    const firstDue = rawFirstDue == null || rawFirstDue === '' ? null
        : intInRange(rawFirstDue, 1, 31, 'Дедлайн задачі на 1–15 число має бути від 1 до 31 або «останній день місяця».');
    if (firstDue != null && firstDue < firstCreate) {
        throw ruleError('Дедлайн задачі на 1–15 число не може бути раніше дня створення.');
    }
    const secondCreate = intInRange(input.secondHalf?.createDay, 1, 15,
        'День створення задачі на 16 – кінець місяця має бути від 1 до 15.');
    const secondDue = intInRange(input.secondHalf?.dueDay, 1, 15,
        'Дедлайн задачі на 16 – кінець місяця має бути від 1 до 15 числа.');
    if (secondDue < secondCreate) throw ruleError('Дедлайн задачі на 16 – кінець місяця не може бути раніше дня створення.');
    const dueTime = String(input.dueTime || '');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dueTime)) throw ruleError('Час дедлайну має бути у форматі ГГ:ХХ.');
    if (!Array.isArray(input.groups)) throw ruleError('Немає списку груп.');
    const known = new Map(current.groups.map(group => [group.key, group]));
    const seen = new Set();
    const groups = input.groups.map(group => {
        const existing = known.get(group?.key);
        if (!existing || seen.has(group.key)) throw ruleError('Невідома або повторена група графіка.');
        seen.add(group.key);
        const ownerProfession = String(group.ownerProfession || '');
        if (!Object.hasOwn(PARK_SCHEDULE_RESPONSIBILITIES, ownerProfession)) {
            throw ruleError(`Оберіть, хто виставляє графік групи «${existing.label}».`);
        }
        return { key: existing.key, ownerProfession, required: group.required !== false, enabled: group.enabled !== false };
    });
    if (groups.length !== known.size) throw ruleError('Передайте всі групи графіка.');
    return {
        enabled: input.enabled !== false,
        firstHalf: { createDay: firstCreate, dueDay: firstDue },
        secondHalf: { createDay: secondCreate, dueDay: secondDue },
        dueTime,
        groups
    };
}

async function saveParkScheduleRule(db, input, { actor, context = DEFAULT_BUSINESS_CONTEXT } = {}) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        await ensureDefaultParkScheduleRule(client, context);
        const current = await loadParkScheduleRule(client, context, { lock: true });
        if (!current) throw ruleError('Правило задачі на графік ще не створене.', 'PARK_SCHEDULE_RULE_MISSING', 404);
        if (input?.updatedAt && current.updatedAt && input.updatedAt !== current.updatedAt) {
            throw ruleError('Налаштування вже змінив інший користувач. Оновіть сторінку.', 'PARK_SCHEDULE_RULE_CHANGED', 409);
        }
        const next = normalizeRuleInput(input, current);
        await client.query(
            `UPDATE park_schedule_task_rule SET enabled = $2, first_half_create_day = $3, first_half_due_day = $4,
                    second_half_create_day = $5, second_half_due_day = $6, due_time = $7::time,
                    updated_by_user_id = $8, updated_at = clock_timestamp()
             WHERE business_context = $1`,
            [context, next.enabled, next.firstHalf.createDay, next.firstHalf.dueDay, next.secondHalf.createDay,
                next.secondHalf.dueDay, next.dueTime, actor?.id || null]
        );
        const changed = next.groups.filter(group => {
            const before = current.groups.find(item => item.key === group.key);
            return before.ownerProfession !== group.ownerProfession || before.required !== group.required
                || before.enabled !== group.enabled;
        });
        if (changed.length) {
            await client.query(
                `UPDATE park_schedule_task_rule_groups g
                 SET owner_profession = c.owner_profession, required = c.required, enabled = c.enabled
                 FROM unnest($2::text[], $3::text[], $4::boolean[], $5::boolean[])
                      AS c(group_key, owner_profession, required, enabled)
                 WHERE g.business_context = $1 AND g.group_key = c.group_key`,
                [context, changed.map(group => group.key), changed.map(group => group.ownerProfession),
                    changed.map(group => group.required), changed.map(group => group.enabled)]
            );
        }
        const saved = await loadParkScheduleRule(client, context);
        await client.query('COMMIT');
        return saved;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

module.exports = { DEFAULT_PARK_SCHEDULE_RULE, DEFAULT_PARK_SCHEDULE_GROUPS, OWNER_TITLES, loadParkScheduleRule,
    saveParkScheduleRule, ensureDefaultParkScheduleRule, normalizeRuleInput, ownerScopes, firstHalfDueDay, lastDayOfMonth };
