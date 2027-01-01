'use strict';

const { CLOSING_ITEMS, CLOSING_PROFESSION, CLOSING_START, CLOSING_TITLE, HANDOVER_TOPICS } = require('../config/shiftClosing');
const { bookingInstant } = require('./bookingTaskRuleDecision');
const { DEFAULT_BUSINESS_CONTEXT, resolveBusinessScope } = require('./businessContext');
const { companyDay, loadCompanyWorkingHours } = require('./companyWorkingHours');
const { canManageJobInstructions, cleanText, inTransaction, instructionError, loadOwnEmployee } = require('./jobInstructions');
const { kyivNow } = require('./locationRounds');
const { listOnShift } = require('./locationRoundShift');
const { hasCurrentParkScheduleMembership } = require('./parkStaffScheduleAccess');
const { scheduledOwnerIds, systemBusinessActor } = require('./shiftTaskOwner');
const { insertChecklistItems } = require('./taskChecklists');
const { getAssignableTaskOwners, taskPersonLabel } = require('./taskExecution');
const { canChangeTaskStatus, normalizeUserId } = require('./taskPolicy');

const SOURCE = 'shift_closing';
const TOPIC_LIMIT = 4000;
const CLOSED_TASK = ['done', 'archived', 'cancelled'];
// The evening shift may finish after midnight, so its list stays current until the morning.
const NIGHT_ENDS = '06:00';

const dayBefore = date => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

function workDay(now = new Date()) {
    const { date, time } = kyivNow(now);
    return time < NIGHT_ENDS ? dayBefore(date) : date;
}

/** The list starts at 19:00, or an hour before closing on a day when the company closes early. */
async function closingHours(db, date) {
    const closesAt = companyDay(await loadCompanyWorkingHours(db), date).closesAt.getTime();
    return { startsAt: Math.min(bookingInstant(date, CLOSING_START), closesAt - 3_600_000), closesAt };
}

// A person whose shift ends exactly at the start time still belongs to the evening.
const shiftMoments = (startsAt, now) => [now.getTime(), startsAt - 60_000];

async function peopleOnShift(db, startsAt, now) {
    const system = await systemBusinessActor(db, DEFAULT_BUSINESS_CONTEXT);
    if (!system) return [];
    // Without the active membership the access policy denies this actor in a membership business.
    const actor = {
        ...system,
        businessMembershipAccess: { ...system.businessMembershipAccess, activeMembership: system.activeBusinessMembership }
    };
    for (const moment of shiftMoments(startsAt, now)) {
        const ids = await scheduledOwnerIds(db, CLOSING_PROFESSION, moment);
        const people = await getAssignableTaskOwners(ids, { pool: db, businessContext: DEFAULT_BUSINESS_CONTEXT, actor });
        if (people.length) return people;
    }
    return [];
}

// Each person is added once, so a manager may still take someone off the task by hand.
async function addPeople(db, taskId, people) {
    await db.query(
        `WITH closing AS (SELECT id, added_user_ids FROM shift_closings WHERE task_id = $1 FOR UPDATE),
         fresh AS (SELECT unnest($2::int[]) AS user_id EXCEPT SELECT unnest(added_user_ids) FROM closing),
         noted AS (UPDATE shift_closings SET added_user_ids = shift_closings.added_user_ids || ARRAY(SELECT user_id FROM fresh)
             FROM closing WHERE shift_closings.id = closing.id AND EXISTS (SELECT 1 FROM fresh))
         INSERT INTO task_co_assignees (task_id, user_id)
         SELECT t.id, person.user_id FROM tasks t CROSS JOIN fresh person
         WHERE t.id = $1 AND t.owner_user_id IS DISTINCT FROM person.user_id AND t.status <> ALL($3::text[])
         ON CONFLICT DO NOTHING`,
        [taskId, people.map(person => person.id), CLOSED_TASK]
    );
}

async function createClosing(pool, createTask, date, people) {
    const afterCommit = [];
    const task = await inTransaction(pool, async client => {
        const claim = (await client.query(
            `INSERT INTO shift_closings (business_context, closing_date) VALUES ($1, $2)
             ON CONFLICT DO NOTHING RETURNING id`,
            [DEFAULT_BUSINESS_CONTEXT, date]
        )).rows[0];
        if (!claim) return null;
        const [owner] = people;
        const created = await createTask({
            title: CLOSING_TITLE,
            description: 'Спільний список для всіх адміністраторів на зміні. Передача зміни: сторінка «Посадові інструкції», вкладка «Закриття зміни».',
            date,
            assigned_to: owner.label,
            owner_user_id: owner.id,
            deadline: new Date(bookingInstant(date, '23:59') + 59_000).toISOString(),
            created_by: 'system',
            created_by_user_id: null,
            source_type: 'recurring',
            source_module: SOURCE,
            source_id: `${SOURCE}:${date}`,
            task_mode: 'work',
            task_kind: 'checklist',
            category: 'admin',
            visibility: 'team',
            businessContext: DEFAULT_BUSINESS_CONTEXT,
            forceDuplicate: true
        }, { pool: client, afterCommit });
        await insertChecklistItems(client, created.id, CLOSING_ITEMS);
        await client.query('UPDATE shift_closings SET task_id = $2 WHERE id = $1', [claim.id, created.id]);
        await addPeople(client, created.id, people);
        return created;
    });
    for (const notify of afterCommit) notify();
    return task;
}

/** Runs every minute from the recurring task worker; returns the number of created lists. */
async function runShiftClosing(pool, createTask, { now = new Date() } = {}) {
    if (!await isEnabled(pool)) return 0;
    const { date } = kyivNow(now);
    const { startsAt, closesAt } = await closingHours(pool, date);
    if (now < startsAt || now > closesAt) return 0;
    const existing = (await pool.query(
        'SELECT task_id FROM shift_closings WHERE business_context = $1 AND closing_date = $2', [DEFAULT_BUSINESS_CONTEXT, date]
    )).rows[0];
    if (existing && !existing.task_id) return 0;
    const people = await peopleOnShift(pool, startsAt, now);
    if (!people.length) return 0;
    if (existing) {
        await addPeople(pool, existing.task_id, people);
        return 0;
    }
    return await createClosing(pool, createTask, date, people) ? 1 : 0;
}

async function isEnabled(db) {
    const { rows } = await db.query('SELECT enabled FROM shift_closing_settings WHERE business_context = $1', [DEFAULT_BUSINESS_CONTEXT]);
    return rows[0]?.enabled === true;
}

async function setShiftClosingEnabled(db, req, enabled) {
    if (typeof enabled !== 'boolean') throw instructionError('Вкажіть, увімкнути чи вимкнути список', 400, 'SHIFT_CLOSING_INVALID');
    await db.query(
        `INSERT INTO shift_closing_settings (business_context, enabled, updated_by) VALUES ($1, $2, $3)
         ON CONFLICT (business_context) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [DEFAULT_BUSINESS_CONTEXT, enabled, normalizeUserId(req.user)]
    );
}

const CLOSING_SQL = `SELECT closing.id, closing.closing_date::text AS day, closing.task_id, task.status, task.visibility,
        task.owner_user_id, task.created_by_user_id, task.assigned_to, task.owner, task.category, task.business_context,
        ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = task.id) AS co_assignee_user_ids
    FROM shift_closings closing LEFT JOIN tasks task ON task.id = closing.task_id
    WHERE closing.business_context = $1`;

async function closingOn(db, day, { lock = false } = {}) {
    const { rows } = await db.query(`${CLOSING_SQL} AND closing.closing_date = $2${lock ? ' FOR UPDATE OF closing' : ''}`,
        [DEFAULT_BUSINESS_CONTEXT, day]);
    return rows[0] || null;
}

async function closingBefore(db, day) {
    const { rows } = await db.query(`${CLOSING_SQL} AND closing.closing_date < $2 ORDER BY closing.closing_date DESC LIMIT 1`,
        [DEFAULT_BUSINESS_CONTEXT, day]);
    return rows[0] || null;
}

function closes(user, closing) {
    const id = normalizeUserId(user);
    return Boolean(id && closing?.task_id
        && [closing.owner_user_id, ...closing.co_assignee_user_ids].some(value => Number(value) === id));
}

// Handovers mention colleagues, so only administrators, people on this closing and staff managers read them.
async function canViewShiftClosing(db, req, { now } = {}) {
    if (!hasCurrentParkScheduleMembership(req)) return false;
    if (canManageJobInstructions(req)) return true;
    const own = await loadOwnEmployee(db, req);
    return own?.keys.includes(CLOSING_PROFESSION) === true || closes(req.user, await closingOn(db, workDay(now)));
}

// Until the list is on, only people who may turn it on see the tab.
async function showsShiftClosing(db, req) {
    return (canManageJobInstructions(req) || await isEnabled(db)) && canViewShiftClosing(db, req);
}

async function loadItems(db, closing) {
    if (!closing?.task_id) return [];
    const { rows } = await db.query(
        `SELECT item.id, item.title, item.inspection_status, item.inspection_note, item.completed_at, users.name, users.username
         FROM task_subtasks item LEFT JOIN users ON users.id = item.completed_by_user_id
         WHERE item.task_id = $1 AND item.inspection_status IS NOT NULL ORDER BY item.sort_order, item.id`,
        [closing.task_id]
    );
    return rows.map(row => ({
        id: row.id,
        title: row.title,
        status: row.inspection_status,
        note: row.inspection_note || '',
        // A breakdown is recorded from the task card, which does not store who reported it.
        by: row.username && row.inspection_status !== 'issue' ? taskPersonLabel(row) : '',
        at: row.completed_at
    }));
}

async function loadHandover(db, closing) {
    if (!closing) return null;
    const { rows: [row] } = await db.query(
        `SELECT id, topics, author_name, created_at FROM shift_handovers WHERE closing_id = $1 ORDER BY id DESC LIMIT 1`, [closing.id]
    );
    return row ? { id: Number(row.id), topics: row.topics, author: row.author_name, savedAt: row.created_at } : null;
}

const canWriteClosing = (req, closing) => Boolean(closing?.task_id)
    && hasCurrentParkScheduleMembership(req) && resolveBusinessScope(req).canWrite === true
    && canChangeTaskStatus(req.user, closing);

async function closingView(db, req, closing) {
    if (!closing) return null;
    const [items, handover] = await Promise.all([loadItems(db, closing), loadHandover(db, closing)]);
    return {
        day: closing.day,
        taskId: closing.task_id,
        status: closing.status || 'deleted',
        canWrite: canWriteClosing(req, closing),
        items,
        unfinished: items.filter(item => item.status !== 'ok'),
        handover
    };
}

// Why there is no list yet: it must never look like a silent failure.
async function missingReason(db, day, { startsAt, closesAt }, now) {
    if (now < startsAt) return { code: 'not_yet', names: [] };
    if (now > closesAt) return { code: 'closed', names: [] };
    const [people, shift] = await Promise.all([
        peopleOnShift(db, startsAt, now), listOnShift(db, DEFAULT_BUSINESS_CONTEXT, day, ['administrators'])
    ]);
    if (people.length) return { code: 'not_created', names: [] };
    return shift.withoutAccount.length ? { code: 'no_account', names: shift.withoutAccount } : { code: 'nobody', names: [] };
}

async function getShiftClosing(db, req, { now = new Date() } = {}) {
    if (!await canViewShiftClosing(db, req, { now })) {
        throw instructionError('Закриття зміни бачать адміністратори й керівники', 403, 'SHIFT_CLOSING_DENIED');
    }
    const day = workDay(now);
    const [enabled, hours, current, previous] = await Promise.all([
        isEnabled(db), closingHours(db, day), closingOn(db, day), closingBefore(db, day)
    ]);
    return {
        enabled,
        canSwitch: canManageJobInstructions(req, { write: true }),
        startsAt: kyivNow(new Date(hours.startsAt)).time,
        day,
        topics: HANDOVER_TOPICS,
        current: await closingView(db, req, current),
        reason: current || !enabled ? null : await missingReason(db, day, hours, now),
        previous: await closingView(db, req, previous)
    };
}

async function saveShiftHandover(pool, req, payload = {}, { now = new Date() } = {}) {
    const topics = Object.fromEntries(HANDOVER_TOPICS.map(({ key }, index) => [
        key, cleanText(payload.topics?.[key], TOPIC_LIMIT, `Тема ${index + 1}`, { multiline: true })
    ]));
    if (!Object.values(topics).some(Boolean)) {
        throw instructionError('Заповніть хоча б одну тему', 400, 'SHIFT_HANDOVER_EMPTY');
    }
    return inTransaction(pool, async db => {
        const closing = await closingOn(db, workDay(now), { lock: true });
        if (!canWriteClosing(req, closing) || !await canViewShiftClosing(db, req, { now })) {
            throw instructionError('Передачу зміни пише той, хто закриває цю зміну', 403, 'SHIFT_HANDOVER_DENIED');
        }
        const latest = await loadHandover(db, closing);
        if (payload.day !== closing.day || (latest?.id || null) !== (payload.baseId ?? null)) {
            throw instructionError('Передачу зміни вже оновили. Скопіюйте свій текст і оновіть сторінку', 409, 'SHIFT_HANDOVER_CHANGED');
        }
        const userId = normalizeUserId(req.user);
        await db.query(
            `INSERT INTO shift_handovers (closing_id, topics, author_user_id, author_name)
             SELECT $1, $2::jsonb, $3, left($4, 200)`,
            [closing.id, JSON.stringify(topics), userId, taskPersonLabel(req.user)]
        );
    });
}

module.exports = {
    canViewShiftClosing,
    getShiftClosing,
    runShiftClosing,
    saveShiftHandover,
    setShiftClosingEnabled,
    showsShiftClosing,
    workDay
};
