'use strict';

const { activeTaskBusinessContext, appendTaskBusinessScopeSql } = require('./taskBusinessScope');
const { buildTaskVisibilityScope, canChangeTaskStatus, normalizeUserId } = require('./taskPolicy');

const { businessUserAccessSql } = require('./businessUserAccess');
const { buildAuthoredTeamTaskMatch } = require('./taskPersonalScope');


const MAX_ITEMS = 100;
const MAX_TITLE = 1000;
const MAX_NOTE = 2000;
const OPEN_STATUSES = ['todo', 'in_progress', 'waiting', 'blocked'];

function checklistError(message, statusCode = 400, code = 'TASK_CHECKLIST_INVALID') {
    return Object.assign(new Error(message), { statusCode, code });
}

function checklistId(value) {
    const id = Number(value);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
        throw checklistError('Некоректний номер задачі або пункту.');
    }
    return id;
}

function checklistText(raw, maxLength, required = false) {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length > maxLength || (required && !text)) {
        throw checklistError(required
            ? `Введіть текст завдовжки від 1 до ${maxLength} символів.`
            : `Скоротіть текст до ${maxLength} символів.`);
    }
    return text;
}

function normalizeChecklistItems(items) {
    if (items === undefined) return [];
    if (!Array.isArray(items) || !items.length || items.length > MAX_ITEMS) {
        throw checklistError(`Додайте від 1 до ${MAX_ITEMS} пунктів чек-листа.`);
    }
    return items.map(item => checklistText(item, MAX_TITLE, true));
}

async function insertChecklistItems(client, taskId, items) {
    if (!items.length) return;
    await client.query(
        `INSERT INTO task_subtasks (task_id, title, sort_order, inspection_status)
         SELECT $1, title, position, 'pending'
         FROM unnest($2::text[]) WITH ORDINALITY AS ordered(title, position)`,
        [taskId, items]
    );
}

async function loadChecklistTask(client, id, user, businessScope, { lock = false, allowAuthor = false } = {}) {
    const params = [checklistId(id)];
    const visibility = buildTaskVisibilityScope(user, params, 't').replace(/^AND\s+/, '');
    const authored = allowAuthor ? buildAuthoredTeamTaskMatch(user, params, 't') : 'FALSE';
    const scope = appendTaskBusinessScopeSql(params, businessScope, 't');
    const result = await client.query(
        `SELECT t.*, ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = t.id) AS co_assignee_user_ids
         FROM tasks t WHERE t.id = $1 AND ((${visibility}) OR (${authored})) ${scope}${lock ? ' FOR UPDATE OF t' : ''}`,
        params
    );
    if (!result.rows[0]) throw checklistError('Задачу не знайдено.', 404, 'TASK_CHECKLIST_NOT_FOUND');
    return result.rows[0];
}

async function lockChecklistItem(client, taskId, itemId, user, businessScope, { lock = true, allowTerminal = false } = {}) {
    // All inspection writes take the task lock first, including concurrent completion.
    const task = await loadChecklistTask(client, taskId, user, businessScope, { lock });
    const allowed = canChangeTaskStatus(user, task);
    if (!allowed) throw checklistError('Недостатньо прав для проходження чек-листа.', 403, 'TASK_CHECKLIST_FORBIDDEN');
    if (!allowTerminal && ['done', 'archived', 'cancelled'].includes(task.status)) {
        throw checklistError('Чек-лист завершено.', 409, 'TASK_CHECKLIST_CLOSED');
    }
    const result = await client.query(
        `SELECT id, title, inspection_status, zone_id FROM task_subtasks
         WHERE task_id = $1 AND id = $2 AND inspection_status IS NOT NULL`,
        [task.id, checklistId(itemId)]
    );
    if (!result.rows[0]) throw checklistError('Пункт не знайдено.', 404, 'TASK_CHECKLIST_NOT_FOUND');
    return { task, item: result.rows[0] };
}

// A location round closes its items through its own API, which checks the QR code and the place first.
// Here a round item may only get a repair, once it is closed or its place check by this person is recorded.
function assertRoundItemWrite(row, { round, addRepair }) {
    if (!row.round_item || round || (addRepair && row.round_open)) return;
    throw checklistError('Цей пункт закривається в обході: онови сторінку й скористайся кнопками обходу.',
        409, 'ROUND_ITEM_PROTECTED');
}

async function saveChecklistResult(client, item, status, note, {
    addRepair = false, actorId = null, method = null, round = false
} = {}) {
    if (!['pending', 'ok', 'issue', 'skipped'].includes(status)) {
        throw checklistError('Виберіть результат огляду.');
    }
    const text = checklistText(note, MAX_NOTE, status === 'skipped');
    const result = await client.query(
        `SELECT EXISTS (SELECT 1 FROM task_checklist_repairs WHERE subtask_id = $1) AS linked,
                EXISTS (SELECT 1 FROM location_round_task_items WHERE subtask_id = $1) AS round_item,
                (EXISTS (SELECT 1 FROM task_subtasks WHERE id = $1 AND is_done)
                 OR EXISTS (SELECT 1 FROM location_round_scans WHERE subtask_id = $1 AND user_id = $2)) AS round_open`,
        [item.id, actorId]
    );
    assertRoundItemWrite(result.rows[0], { round, addRepair });
    if (result.rows[0].linked && status !== 'issue') {
        throw checklistError('За пунктом уже зафіксовано поломку.', 409, 'TASK_CHECKLIST_REPAIR_EXISTS');
    }
    if (status === 'issue' && !addRepair && !result.rows[0].linked) {
        throw checklistError('Створіть або прив’яжіть задачу на поломку.');
    }
    await client.query(
        `UPDATE task_subtasks SET inspection_status = $2, inspection_note = $3,
             is_done = $2 <> 'pending',
             completed_at = CASE WHEN $2 = 'pending' THEN NULL
                 WHEN $2 = 'issue' AND $6 THEN COALESCE(completed_at, NOW()) ELSE NOW() END,
             completed_by_user_id = CASE $2 WHEN 'pending' THEN NULL
                 WHEN 'issue' THEN COALESCE(completed_by_user_id, $4) ELSE $4 END,
             completion_method = CASE $2 WHEN 'pending' THEN NULL
                 WHEN 'issue' THEN COALESCE(completion_method, $5) ELSE $5 END,
             updated_at = NOW() WHERE id = $1`,
        [item.id, status, text || null, actorId, method, result.rows[0].round_item === true]
    );
}

async function attachChecklistRepair(client, itemId, repairId, note) {
    await client.query(
        `INSERT INTO task_checklist_repairs (subtask_id, repair_task_id, note)
         VALUES ($1, $2, $3) ON CONFLICT (subtask_id, repair_task_id)
         DO UPDATE SET note = EXCLUDED.note`,
        [itemId, repairId, checklistText(note, MAX_NOTE, true)]
    );
}

async function linkExistingChecklistRepair(client, { task, item, repairId, note, user, businessScope }) {
    const repair = await loadChecklistTask(client, repairId, user, businessScope, { allowAuthor: true });
    if (task.visibility !== 'team' || task.task_mode !== 'work' || repair.id === task.id || activeTaskBusinessContext(repair.business_context) !== activeTaskBusinessContext(task.business_context)
        || !OPEN_STATUSES.includes(repair.status) || repair.task_kind === 'checklist'
        || repair.visibility !== 'team' || repair.task_mode !== 'work') {
        throw checklistError('Виберіть відкриту робочу задачу з доступом для команди.');
    }
    await saveChecklistResult(client, item, 'issue', note, { addRepair: true, actorId: normalizeUserId(user) });
    await attachChecklistRepair(client, item.id, repair.id, note);
    // The linked task becomes a repair; its source and history stay as they were.
    await client.query(
        `UPDATE tasks SET category = 'repair', subcategory = NULL, repair_zone_id = COALESCE(repair_zone_id, $2),
             updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1 AND (category IS DISTINCT FROM 'repair' OR (repair_zone_id IS NULL AND $2::int IS NOT NULL))`,
        [repair.id, item.zone_id || null]
    );
    return addRepairObservers(client, repair, user, businessScope, task.control_meta?.inspectionPilot === true);
}

function profileName(value) {
    return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('uk');
}

function isGameArea(title) {
    return /дитяча зона|батут|ігрова зона|тарзан|смуга перешкод|приставк|бульбашков|уф[- ]кімнат/iu.test(title);
}

async function parkRepairOwner(client, actor, businessScope) {
    if (activeTaskBusinessContext(businessScope) !== 'event_genix') return null;
    const params = [];
    const access = businessUserAccessSql(actor, params, 'u', businessScope);
    const { rows } = await client.query(
        `SELECT u.id, u.name AS label FROM users u
         WHERE u.is_active IS DISTINCT FROM FALSE AND ${access.roleSql} = 'senior_instructor' ${access.condition}`,
        params
    );
    const matches = rows.filter(person => ['бугера назар', 'назар бугера'].includes(profileName(person.label)));
    return matches.length === 1 ? matches[0] : null;
}

async function addRepairObservers(client, repair, actor, businessScope, pilot) {
    if (activeTaskBusinessContext(businessScope) !== 'event_genix') return null;
    const params = [];
    const access = businessUserAccessSql(actor, params, 'u', businessScope);
    const { rows } = await client.query(
        `SELECT u.id, u.name, ${access.roleSql} AS role, settings.business_context IS NOT NULL AS is_observer
         FROM users u
         LEFT JOIN location_round_settings settings
             ON settings.business_context = 'event_genix' AND u.id = ANY(settings.observer_user_ids)
         WHERE u.is_active IS DISTINCT FROM FALSE
           AND (settings.business_context IS NOT NULL OR ${access.roleSql} IN ('director', 'creator'))
           ${access.condition}`,
        params
    );

    const directors = rows.filter(row => row.role === 'director'
        && ['наталія', 'наталія федорова', 'федорова наталія'].includes(profileName(row.name)));
    const testers = rows.filter(row => row.role === 'creator'
        && ['сергій', 'сергій арт', 'арт сергій'].includes(profileName(row.name)));
    // The observers are chosen in the round settings. Until then the previous recipient stays.
    const chosen = rows.filter(row => row.is_observer);
    const observers = chosen.length ? chosen : directors.length === 1 ? directors : [];
    const tester = pilot && testers.length === 1 ? testers[0] : null;
    const observerIds = [...observers.map(person => person.id), tester?.id].filter(id => id && id !== Number(repair.owner_user_id));
    for (const id of new Set(observerIds)) {
        await client.query(
            `INSERT INTO task_observers (task_id, user_id, access_level, added_by)
             VALUES ($1, $2, 'materials', $3) ON CONFLICT (task_id, user_id) DO NOTHING`,
            [repair.id, id, normalizeUserId(actor)]
        );
    }
    if (!observers.length) return { message: 'Спостерігача за поломками не вибрано або його профіль вимкнено. Перевірте налаштування обходу.' };
    const results = [];
    for (const observer of observers) results.push(await notifyRepairObserver(client, repair, actor, observer));
    const message = results.map(result => result.message).filter(Boolean).join(' ');
    // One observer without Telegram is reported even when the others were notified.
    const { status } = results.find(result => result.status === 'unavailable') || results.find(result => result.status) || {};
    return { ...(status && { status }), ...(message && { message }) };
}

async function notifyRepairObserver(client, repair, actor, observer) {
    const { name } = observer;
    if (observer.id === Number(repair.owner_user_id)) {
        return { message: `${name}: призначено виконавцем, тому діє звичайне сповіщення про призначення.` };
    }
    const { rows: [delivery] } = await client.query(
        `INSERT INTO telegram_crm_delivery_outbox
            (task_id, owner_user_id, binding_version, assignment_role, assigner_user_id)
         SELECT $1, b.user_id, b.version, 'observer', $3
         FROM telegram_crm_bindings b
         JOIN telegram_crm_settings s ON s.singleton AND s.mode IN ('read','write')
         WHERE b.user_id = $2 AND b.pilot_enabled AND b.verified_at IS NOT NULL
         ON CONFLICT (task_id, owner_user_id) WHERE event_kind = 'assignment' AND assignment_role = 'observer'
         DO NOTHING RETURNING status`,
        [repair.id, observer.id, normalizeUserId(actor)]
    );
    const existing = delivery || (await client.query(
        `SELECT status FROM telegram_crm_delivery_outbox
         WHERE task_id = $1 AND owner_user_id = $2 AND event_kind = 'assignment' AND assignment_role = 'observer'`,
        [repair.id, observer.id]
    )).rows[0];
    return existing ? { status: existing.status } : { status: 'unavailable', message: `${name}: Telegram недоступний, спостереження додано в CRM.` };
}

module.exports = {
    checklistError, checklistId, checklistText, normalizeChecklistItems, insertChecklistItems,
    loadChecklistTask, lockChecklistItem, saveChecklistResult, attachChecklistRepair, linkExistingChecklistRepair, addRepairObservers, isGameArea, parkRepairOwner
};
