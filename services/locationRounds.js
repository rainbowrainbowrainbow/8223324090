'use strict';

const {
    addRepairObservers, attachChecklistRepair, checklistError, checklistId, checklistText, insertChecklistItems, loadChecklistTask,
    lockChecklistItem, saveChecklistResult
} = require('./taskChecklists');
const { evaluatePresence } = require('./locationRoundPresence');
const { listAdministratorsOnShift } = require('./locationRoundShift');
const { isTestMode, roundTaskAudience } = require('./locationRoundTestMode');
const { companyDay, loadCompanyWorkingHours } = require('./companyWorkingHours');
const { appendTaskBusinessScopeSql } = require('./taskBusinessScope');
const { defaultDeliverers } = require('./taskKpiReminder');
const { buildAuthoredTeamTaskMatch } = require('./taskPersonalScope');
const { buildTaskVisibilityScope, normalizeUserId } = require('./taskPolicy');
const { listTaskOwnerCandidates, taskPersonLabel } = require('./taskExecution');
const { zoneResponsible } = require('./workZones');

const ROUND_SOURCE = 'location_rounds';
const QR_REPAIR_SOURCE = 'location_round_qr';
const CLOSED_STATUSES = ['done', 'archived', 'cancelled'];
const POINT_RETENTION_DAYS = 7;
const REMIND_PAUSE_MS = 30 * 60 * 1000;

function kyivNow(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Kyiv', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).formatToParts(now).map(({ type, value }) => [type, value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    return { date, time: `${parts.hour}:${parts.minute}`, weekday: new Date(date + 'T00:00:00Z').getUTCDay() || 7 };
}

const deadlineFor = (rule, weekday) => String(weekday >= 6 ? rule.weekend_deadline : rule.weekday_deadline).slice(0, 5);

async function inTransaction(db, work) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally {
        client.release();
    }
}

async function loadSettings(db, businessContext) {
    const { rows } = await db.query('SELECT * FROM location_round_settings WHERE business_context = $1', [businessContext]);
    if (!rows[0]) throw checklistError('Обходи ще не налаштовано: немає стартових зон, місць і правила. Їх створюють один раз після оновлення CRM.', 404, 'ROUND_SETTINGS_MISSING');
    return rows[0];
}

async function activeUser(db, ids) {
    const wanted = ids.map(Number).filter(Boolean);
    const { rows } = await db.query(
        `SELECT id, username, name FROM users WHERE id = ANY($1::int[]) AND is_active IS DISTINCT FROM FALSE
         ORDER BY array_position($1::int[], id) LIMIT 1`, [wanted]
    );
    return rows[0] || null;
}

function fallbackReason(shift, usesReserve) {
    const reason = shift.withoutAccount.length
        ? `В адміністраторів на зміні немає акаунта CRM: ${shift.withoutAccount.join(', ')}.`
        : 'У графіку на сьогодні немає адміністраторів.';
    return usesReserve ? reason : `${reason} Резервну людину не вибрано, тому обхід отримав той, хто налаштовував правило.`;
}

// New people on the shift join the open round; nobody is removed, so closed items keep their author.
// Kept up to date all day: a person replaced in the schedule must not carry a missed round.
async function recordShift(db, rule, date, shift) {
    await db.query(
        `UPDATE location_round_tasks SET shift_user_ids = $3, shift_without_account = $4
         WHERE rule_id = $1 AND round_date = $2 AND (shift_user_ids, shift_without_account) IS DISTINCT FROM ($3::int[], $4::text[])`,
        [rule.id, date, shift.users.map(person => person.id).sort((a, b) => a - b), shift.withoutAccount]);
}

async function addShiftToRound(client, taskId, users) {
    if (!users.length) return;
    await client.query(
        `INSERT INTO task_co_assignees (task_id, user_id)
         SELECT t.id, person.user_id FROM tasks t CROSS JOIN unnest($2::int[]) AS person(user_id)
         WHERE t.id = $1 AND t.owner_user_id IS DISTINCT FROM person.user_id AND t.status <> ALL($3::text[])
         ON CONFLICT DO NOTHING`,
        [taskId, users.map(user => user.id), CLOSED_STATUSES]
    );
}

async function createRound(db, createTask, rule, clock, shift) {
    const afterCommit = [];
    const task = await inTransaction(db, async client => {
        const claim = await client.query(
            `INSERT INTO location_round_tasks (rule_id, round_date) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING rule_id`,
            [rule.id, clock.date]
        );
        if (!claim.rowCount) return null;
        const items = (await client.query(
            `SELECT item.section, item.title, item.checks, item.location_id, item.zone_id, location.name AS location_name
             FROM location_round_items item LEFT JOIN location_round_locations location ON location.id = item.location_id
             WHERE item.rule_id = $1
             ORDER BY array_position(ARRAY['manual', 'scan', 'final'], item.section), item.sort_order, item.id`, [rule.id]
        )).rows;
        const settings = await loadSettings(client, rule.business_context);
        const fallback = shift.users.length ? null
            : await activeUser(client, [settings.reserve_user_id, rule.updated_by_user_id]);
        const owner = shift.users[0] || fallback;
        if (!items.length || !owner) {
            throw checklistError(owner ? 'У правилі обходу немає пунктів.' : 'Немає кому призначити обхід: вибери резервну людину.',
                409, 'ROUND_NOT_ASSIGNABLE');
        }
        const deadline = await client.query(
            `SELECT (($1::date + $2::time + interval '59 seconds') AT TIME ZONE 'Europe/Kyiv') AS at`,
            [clock.date, deadlineFor(rule, clock.weekday)]
        );
        const audience = roundTaskAudience({ locationRoundRuleId: rule.id });
        const created = await createTask({
            title: rule.title,
            description: 'Задача відділу адміністраторів на сьогодні. Пункти закриває будь-хто на зміні.',
            date: clock.date,
            assigned_to: owner.username,
            owner_user_id: owner.id,
            deadline: deadline.rows[0].at.toISOString(),
            created_by: 'system',
            created_by_user_id: null,
            source_type: 'recurring',
            source_module: ROUND_SOURCE,
            source_id: `${rule.id}:${clock.date}`,
            task_mode: 'work',
            task_kind: 'checklist',
            category: 'admin',
            ...audience.fields,
            businessContext: rule.business_context,
            forceDuplicate: true
        }, { pool: client, afterCommit, ...audience.options });
        await insertChecklistItems(client, created.id, items.map(item => item.location_name || item.title));
        await client.query(
            `INSERT INTO location_round_task_items (subtask_id, task_id, section, location_id, location_name, checks)
             SELECT subtask.id, subtask.task_id, item->>'section', (item->>'location_id')::int, item->>'location_name',
                    ARRAY(SELECT jsonb_array_elements_text(item->'checks'))
             FROM task_subtasks subtask
             JOIN jsonb_array_elements($2::jsonb) WITH ORDINALITY AS source(item, position) ON source.position = subtask.sort_order
             WHERE subtask.task_id = $1`,
            [created.id, JSON.stringify(items)]
        );
        await client.query(
            `UPDATE task_subtasks subtask SET zone_id = (source.item->>'zone_id')::int
             FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS source(item, position)
             WHERE subtask.task_id = $1 AND source.position = subtask.sort_order`,
            [created.id, JSON.stringify(items)]
        );
        await addShiftToRound(client, created.id, shift.users);
        await client.query(
            `UPDATE location_round_tasks SET task_id = $3, fallback_user_id = $4, fallback_reason = $5
             WHERE rule_id = $1 AND round_date = $2`,
            [rule.id, clock.date, created.id, fallback?.id || null,
                fallback ? fallbackReason(shift, Number(fallback.id) === Number(settings.reserve_user_id)) : null]
        );
        return created;
    });
    for (const notify of afterCommit) notify();
    return task;
}

// Runs every minute from the recurring task worker.
async function runLocationRounds(db, createTask, { now = new Date(), onError = () => {} } = {}) {
    await db.query(
        `UPDATE location_round_scans SET point_lat = NULL, point_lng = NULL, point_accuracy_m = NULL
         WHERE point_lat IS NOT NULL AND created_at < $1::timestamptz - make_interval(days => $2)`, [now, POINT_RETENTION_DAYS]
    );
    const clock = kyivNow(now);
    const { rows: rules } = await db.query(
        `SELECT rule.*, round.task_id, round.rule_id IS NOT NULL AS created
         FROM location_round_rules rule
         LEFT JOIN location_round_tasks round ON round.rule_id = rule.id AND round.round_date = $1
         WHERE rule.archived_at IS NULL AND (rule.enabled OR round.task_id IS NOT NULL)`, [clock.date]
    );
    let created = 0;
    for (const rule of rules) {
        try {
            const due = !rule.created && rule.weekdays.map(Number).includes(clock.weekday)
                && clock.time >= String(rule.create_time).slice(0, 5) && clock.time < deadlineFor(rule, clock.weekday);
            if (!due && !rule.task_id) continue;
            const shift = await listAdministratorsOnShift(db, rule.business_context, clock.date);
            if (isTestMode() && !shift.users.length) continue;
            if (rule.task_id) await addShiftToRound(db, rule.task_id, shift.users);
            else if (await createRound(db, createTask, rule, clock, shift)) created++;
            await recordShift(db, rule, clock.date, shift);
        } catch (error) {
            onError(error, rule);
        }
    }
    return created;
}

async function loadRound(db, taskId) {
    const { rows } = await db.query(
        `SELECT round.*, round.round_date::text AS round_date, rule.title, rule.business_context, rule.updated_by_user_id,
                task.deadline AT TIME ZONE 'UTC' AS deadline
         FROM location_round_tasks round JOIN location_round_rules rule ON rule.id = round.rule_id
         JOIN tasks task ON task.id = round.task_id
         WHERE round.task_id = $1`, [taskId]
    );
    if (!rows[0]) throw checklistError('Обхід не знайдено.', 404, 'ROUND_NOT_FOUND');
    return rows[0];
}

const isParticipant = (round, shift, userId) => shift.users.some(user => user.id === userId)
    || Number(round.fallback_user_id) === userId;

function assertParticipant(round, shift, userId, now) {
    if (round.round_date !== kyivNow(now).date) {
        throw checklistError('Цей обхід уже минув.', 409, 'ROUND_NOT_TODAY');
    }
    if (!isParticipant(round, shift, userId)) {
        throw checklistError('Сьогодні тебе немає на зміні адміністраторів, тому обхід закрити не можна.', 403, 'ROUND_NOT_ON_SHIFT');
    }
}

async function logScan(client, { taskId, subtaskId = null, locationId = null, userId, method, closed, presence }) {
    await client.query(
        `INSERT INTO location_round_scans (task_id, subtask_id, location_id, user_id, method, closed_items, geo_state, wifi_state,
                                           mark, point_lat, point_lng, point_accuracy_m)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [taskId, subtaskId, locationId, userId, method, closed, presence.geoState, presence.wifiState, presence.mark,
            presence.point?.lat ?? null, presence.point?.lng ?? null,
            presence.point ? Math.min(Math.round(presence.point.accuracy), 1000000) : null]
    );
    if (presence.wifiState === 'ok') {
        await client.query(
            `UPDATE location_round_settings SET wifi_seen_at = NOW()
             WHERE business_context = (SELECT business_context FROM tasks WHERE id = $1)`, [taskId]
        );
    }
}

const ITEM_SQL = `SELECT subtask.id, subtask.title, subtask.inspection_status AS status, subtask.inspection_note AS note,
        subtask.completed_at, subtask.completed_by_user_id, subtask.completion_method, subtask.zone_id, item.section, item.location_id, item.checks,
        users.name AS user_name, users.username
    FROM location_round_task_items item
    JOIN task_subtasks subtask ON subtask.id = item.subtask_id
    LEFT JOIN users ON users.id = subtask.completed_by_user_id
    WHERE item.task_id = $1`;

function itemView(row) {
    return {
        id: row.id,
        title: row.title,
        section: row.section,
        checks: row.checks,
        status: row.status,
        note: row.note,
        method: row.completion_method,
        closedAt: row.completed_at,
        closedBy: row.completed_by_user_id
            ? { id: row.completed_by_user_id, name: taskPersonLabel({ id: row.completed_by_user_id, name: row.user_name, username: row.username }) }
            : null
    };
}

const REPAIR_SQL = `SELECT link.subtask_id, link.checked_at, link.reminded_at, repair.id, repair.title, repair.status, repair.source_type,
        repair.date, repair.deadline, repair.owner_user_id, owner.name AS owner_name, owner.username AS owner_username,
        checker.name AS checker_name, checker.username AS checker_username
    FROM task_checklist_repairs link
    JOIN task_subtasks subtask ON subtask.id = link.subtask_id
    JOIN tasks repair ON repair.id = link.repair_task_id
    LEFT JOIN users owner ON owner.id = repair.owner_user_id
    LEFT JOIN users checker ON checker.id = link.checked_by_user_id
    WHERE subtask.task_id = $1`;

const canRemind = (repair, now) => !CLOSED_STATUSES.includes(repair.status) && Boolean(repair.owner_user_id)
    && (!repair.reminded_at || now - new Date(repair.reminded_at) >= REMIND_PAUSE_MS);

function repairView(repair, { userId, participant, canOpen, now, opensAt }) {
    return {
        id: repair.id,
        title: repair.title,
        status: repair.status,
        kind: repair.source_type === 'checklist_cleaning' ? 'cleaning' : 'repair',
        owner: repair.owner_user_id
            ? taskPersonLabel({ id: repair.owner_user_id, name: repair.owner_name, username: repair.owner_username }) : null,
        date: repair.date,
        deadline: repair.deadline,
        remindedAt: repair.reminded_at,
        notReady: !CLOSED_STATUSES.includes(repair.status) && now >= opensAt,
        checkedAt: repair.checked_at,
        checkedBy: repair.checked_at ? taskPersonLabel({ name: repair.checker_name, username: repair.checker_username }) : null,
        canOpen,
        canRemind: participant && Number(repair.owner_user_id) !== userId && canRemind(repair, now),
        canCheck: participant && repair.status === 'done' && !repair.checked_at
    };
}

// Reporting a problem does not open somebody else's task: the link appears only for those who can read it anyway.
async function openableTasks(db, ids, user, scope) {
    if (!ids.length) return new Set();
    const params = [ids];
    const visibility = buildTaskVisibilityScope(user, params, 't').replace(/^AND\s+/i, '');
    const authored = buildAuthoredTeamTaskMatch(user, params, 't');
    const business = appendTaskBusinessScopeSql(params, scope, 't');
    const { rows } = await db.query(
        `SELECT t.id FROM tasks t WHERE t.id = ANY($1::int[]) AND (${visibility || 'TRUE'} OR ${authored || 'FALSE'}) ${business}`, params);
    return new Set(rows.map(row => row.id));
}

// Any administrator of the round may remind the executor or confirm the result, without editing the task itself.
async function followRepair(db, { taskId, repairId, action, user, scope, now = new Date(), deliver = defaultDeliverers().crm }) {
    const userId = normalizeUserId(user);
    const reminder = await inTransaction(db, async client => {
        const task = await loadChecklistTask(client, taskId, user, scope);
        const round = await loadRound(client, task.id);
        const shift = await listAdministratorsOnShift(client, round.business_context, round.round_date);
        if (!isParticipant(round, shift, userId)) {
            throw checklistError('Це можуть робити адміністратори, які були на зміні цього обходу.', 403, 'ROUND_NOT_ON_SHIFT');
        }
        const repair = (await client.query(`${REPAIR_SQL} AND repair.id = $2 FOR UPDATE OF link`,
            [task.id, checklistId(repairId)])).rows[0];
        if (!repair) throw checklistError('Задачу з цього обходу не знайдено.', 404, 'ROUND_REPAIR_NOT_FOUND');
        if (action === 'check') {
            if (repair.status !== 'done') throw checklistError('Задачу ще не виконано.', 409, 'ROUND_REPAIR_OPEN');
            await client.query(
                `UPDATE task_checklist_repairs link SET checked_at = $3, checked_by_user_id = $4 FROM task_subtasks subtask
                 WHERE subtask.id = link.subtask_id AND subtask.task_id = $1 AND link.repair_task_id = $2 AND link.checked_at IS NULL`,
                [task.id, repair.id, now, userId]);
            return null;
        }
        if (Number(repair.owner_user_id) === userId || !canRemind(repair, now)) {
            throw checklistError('Нагадати можна про відкриту задачу раз на 30 хвилин.', 409, 'ROUND_REMINDER_NOT_NOW');
        }
        await client.query(
            `UPDATE task_checklist_repairs link SET reminded_at = $3 FROM task_subtasks subtask
             WHERE subtask.id = link.subtask_id AND subtask.task_id = $1 AND link.repair_task_id = $2`, [task.id, repair.id, now]);
        return {
            userId: repair.owner_user_id,
            text: `Нагадування з обходу: ${repair.title}. Нагадує ${taskPersonLabel({ id: userId, name: user.name, username: user.username })}.`,
            metadata: { type: 'round_repair_reminder', taskId: repair.id, task_id: repair.id }
        };
    });
    if (reminder) await deliver(reminder);
    return roundView(db, { taskId, user, scope, now });
}

// The admin sees that an item is closed and by whom; the place check result stays with the director (roundMarks).
async function roundView(db, { taskId, user, scope, now = new Date() }) {
    const task = await loadChecklistTask(db, taskId, user, scope);
    const round = await loadRound(db, task.id);
    const settings = await loadSettings(db, round.business_context);
    const [items, repairs, shift] = [
        (await db.query(`${ITEM_SQL} ORDER BY subtask.sort_order, subtask.id`, [task.id])).rows.map(itemView),
        (await db.query(
            `${REPAIR_SQL} ORDER BY repair.id`, [task.id]
        )).rows,
        await listAdministratorsOnShift(db, round.business_context, round.round_date)
    ];
    const openable = await openableTasks(db, repairs.map(repair => repair.id), user, scope);
    const participant = isParticipant(round, shift, normalizeUserId(user));
    const people = new Map(shift.users.map(person => [person.id, { id: person.id, name: person.name, onShift: true, closed: 0 }]));
    for (const { closedBy } of items) {
        if (!closedBy) continue;
        const person = people.get(closedBy.id) || { ...closedBy, onShift: false, closed: 0 };
        person.closed++;
        people.set(closedBy.id, person);
    }
    const isToday = round.round_date === kyivNow(now).date;
    const { opensAt } = companyDay(await loadCompanyWorkingHours(db), round.round_date);
    return {
        taskId: task.id,
        title: round.title,
        date: round.round_date,
        deadline: round.deadline,
        status: task.status,
        testMode: isTestMode(),
        canClose: isToday && !CLOSED_STATUSES.includes(task.status) && participant,
        needsLocation: settings.geo_enabled && settings.lat !== null,
        fallbackReason: round.fallback_reason,
        withoutAccount: shift.withoutAccount,
        people: [...people.values()],
        closed: items.filter(item => item.status !== 'pending').length,
        total: items.length,
        items: items.map(item => ({
            ...item,
            repairs: repairs.filter(repair => repair.subtask_id === item.id)
                .map(repair => repairView(repair, { userId: normalizeUserId(user), participant, canOpen: openable.has(repair.id), now, opensAt }))
        }))
    };
}

async function scanLocation(db, { code, geo, acceptUnknown, ip, user, businessContext, now = new Date() }) {
    const userId = normalizeUserId(user);
    const clean = /^[0-9a-f]{64}$/.test(String(code || '')) ? String(code) : '';
    return inTransaction(db, async client => {
        const location = clean && (await client.query(
            `SELECT id, name FROM location_round_locations WHERE code = $1 AND business_context = $2 AND archived_at IS NULL`,
            [clean, businessContext]
        )).rows[0];
        if (!location) throw checklistError('Цей QR-код більше не діє. Попроси надрукувати новий.', 404, 'ROUND_CODE_UNKNOWN');
        const { date } = kyivNow(now);
        const shift = await listAdministratorsOnShift(client, businessContext, date);
        const rounds = (await client.query(
            `SELECT round.task_id, round.fallback_user_id, task.status,
                    EXISTS (SELECT 1 FROM location_round_task_items item
                            WHERE item.task_id = round.task_id AND item.location_id = $3) AS has_location
             FROM location_round_tasks round
             JOIN location_round_rules rule ON rule.id = round.rule_id AND rule.business_context = $2
             JOIN tasks task ON task.id = round.task_id
             WHERE round.round_date = $1 ORDER BY round.task_id FOR UPDATE OF task`,
            [date, businessContext, location.id]
        )).rows;
        const onShift = shift.users.some(person => person.id === userId);
        const mine = rounds.filter(round => onShift || Number(round.fallback_user_id) === userId);
        if (!onShift && !mine.length) {
            throw checklistError('Сьогодні тебе немає на зміні адміністраторів.', 403, 'ROUND_NOT_ON_SHIFT');
        }
        if (!mine.length) throw checklistError('На сьогодні обходу немає.', 404, 'ROUND_NONE_TODAY');
        const here = mine.filter(round => round.has_location);
        if (!here.length) throw checklistError('Цієї локації немає в сьогоднішньому обході.', 404, 'ROUND_LOCATION_NOT_TODAY');
        const open = here.filter(round => !CLOSED_STATUSES.includes(round.status));

        const settings = await loadSettings(client, businessContext);
        const results = [];
        for (const round of (open.length ? open : here)) {
            const rows = (await client.query(`${ITEM_SQL} AND item.location_id = $2 ORDER BY subtask.sort_order`,
                [round.task_id, location.id])).rows;
            const pending = open.length ? rows.filter(row => row.status === 'pending') : [];
            if (pending.length) {
                const presence = evaluatePresence(settings, { geo, ip, acceptUnknown });
                const method = presence.unknown ? 'manual' : 'scan';
                await addShiftToRound(client, round.task_id, shift.users);
                for (const item of pending) {
                    await saveChecklistResult(client, item, 'ok', presence.unknown ? 'Місце не визначилося' : null,
                        { actorId: userId, method, round: true });
                }
                await logScan(client, { taskId: round.task_id, locationId: location.id, userId, method, closed: pending.length, presence });
            }
            const items = (await client.query(`${ITEM_SQL} AND item.location_id = $2 ORDER BY subtask.sort_order`,
                [round.task_id, location.id])).rows.map(itemView);
            results.push({ taskId: round.task_id, closedNow: pending.length, items });
        }
        return {
            location: location.name,
            repeat: results.every(result => !result.closedNow),
            taskId: results[0].taskId,
            items: results.flatMap(result => result.items)
        };
    });
}

// One open «Відновити QR» task per location, so a week of damaged-code rounds does not create seven tasks.
async function ensureQrRepair(client, createTask, afterCommit, { round, settings, locationId, note, user }) {
    const location = (await client.query('SELECT id, name FROM location_round_locations WHERE id = $1 FOR UPDATE', [locationId])).rows[0];
    if (!location) return null;
    const existing = (await client.query(
        `SELECT task.id FROM location_round_qr_repairs link JOIN tasks task ON task.id = link.task_id
         WHERE link.location_id = $1 AND task.status <> ALL($2::text[]) LIMIT 1`, [locationId, CLOSED_STATUSES]
    )).rows[0];
    if (existing) return existing.id;
    const owner = await activeUser(client, isTestMode() ? [normalizeUserId(user)] : [settings.qr_owner_user_id, round.updated_by_user_id]);
    if (!owner) return null;
    const audience = roundTaskAudience();
    const task = await createTask({
        title: `Відновити QR: ${location.name}`,
        description: `Під час обходу QR-код не прочитався. Коментар: ${note}`,
        date: round.round_date,
        assigned_to: owner.username,
        owner_user_id: owner.id,
        created_by: user.username || 'system',
        created_by_user_id: normalizeUserId(user),
        source_type: 'manual',
        source_module: QR_REPAIR_SOURCE,
        source_id: `${locationId}:${round.task_id}`,
        task_mode: 'work',
        category: 'admin',
        ...audience.fields,
        businessContext: round.business_context,
        forceDuplicate: true
    }, { pool: client, afterCommit, ...audience.options });
    await client.query('INSERT INTO location_round_qr_repairs (location_id, task_id) VALUES ($1, $2)', [locationId, task.id]);
    return task.id;
}

async function lockRoundItem(client, { taskId, itemId, user, scope, now }) {
    // Lock first: adding a co-assignee only shares the task row, and two people upgrading that lock would deadlock.
    await client.query(
        'SELECT 1 FROM tasks WHERE id = $1 AND EXISTS (SELECT 1 FROM location_round_tasks round WHERE round.task_id = tasks.id) FOR UPDATE',
        [checklistId(taskId)]);
    const round = await loadRound(client, taskId);
    const shift = await listAdministratorsOnShift(client, round.business_context, round.round_date);
    assertParticipant(round, shift, normalizeUserId(user), now);
    await addShiftToRound(client, round.task_id, shift.users);
    const { task, item } = await lockChecklistItem(client, round.task_id, itemId, user, scope);
    const row = (await client.query(`${ITEM_SQL} AND subtask.id = $2`, [round.task_id, item.id])).rows[0];
    if (!row) throw checklistError('Пункт не знайдено.', 404, 'ROUND_ITEM_NOT_FOUND');
    return { round, shift, task, item, row };
}

const ITEM_ACTIONS = ['ok', 'issue', 'skipped', 'qr_damaged'];

async function closeRoundItem(db, createTask, { taskId, itemId, action, note, geo, acceptUnknown, ip, user, scope, now = new Date() }) {
    if (!ITEM_ACTIONS.includes(action)) throw checklistError('Вибери дію для пункту.');
    const userId = normalizeUserId(user);
    const text = checklistText(note, 500, action === 'skipped' || action === 'qr_damaged');
    const afterCommit = [];
    const result = await inTransaction(db, async client => {
        const { round, item, row } = await lockRoundItem(client, { taskId, itemId, user, scope, now });
        // Another person may have closed it a moment ago: show their result instead of overwriting it.
        if (row.status !== 'pending') return { already: true, item: itemView(row) };
        if (row.section === 'scan' && ['ok', 'issue'].includes(action)) {
            throw checklistError('Спершу скануй QR на місці. Якщо код не читається, познач «QR пошкоджено».', 409, 'ROUND_SCAN_REQUIRED');
        }
        const settings = await loadSettings(client, round.business_context);
        const presence = evaluatePresence(settings, { geo, ip, acceptUnknown });
        const method = action === 'qr_damaged' ? 'qr_damaged' : 'manual';
        const closes = action !== 'issue';
        if (closes) {
            const reason = [text, presence.unknown ? 'Місце не визначилося' : ''].filter(Boolean).join(' · ').slice(0, 500);
            await saveChecklistResult(client, item, action === 'skipped' ? 'skipped' : 'ok', reason, { actorId: userId, method, round: true });
        }
        await logScan(client, {
            taskId: round.task_id, subtaskId: item.id, locationId: row.location_id, userId, method, closed: closes ? 1 : 0, presence
        });
        const qrTaskId = action === 'qr_damaged'
            ? await ensureQrRepair(client, createTask, afterCommit, { round, settings, locationId: row.location_id, note: text, user })
            : null;
        const saved = (await client.query(`${ITEM_SQL} AND subtask.id = $2`, [round.task_id, item.id])).rows[0];
        return { already: false, item: itemView(saved), qrTaskId };
    });
    for (const notify of afterCommit) notify();
    return result;
}

// In the test the tester is the only possible executor, so a form can never hand the task to somebody else.
async function repairPeople(db, { round, row, shift, user, scope, now }) {
    if (isTestMode()) {
        const people = shift.users.map(person => ({ id: person.id, label: person.name, zone: true }));
        return { zone: null, people, defaultOwnerId: people[0]?.id || null };
    }
    const responsible = await zoneResponsible(db, { item: row, businessContext: round.business_context, now });
    const known = new Set(responsible.people.map(person => person.id));
    const others = (await listTaskOwnerCandidates({ actor: user, businessScope: scope, pool: db })).filter(person => !known.has(person.id));
    return { ...responsible, people: [...responsible.people, ...others.map(({ id, label }) => ({ id, label }))] };
}

async function roundRepairPeople(db, { taskId, itemId, user, scope, now = new Date() }) {
    return inTransaction(db, async client => {
        const locked = await lockRoundItem(client, { taskId, itemId, user, scope, now });
        return repairPeople(client, { ...locked, user, scope, now });
    });
}

const REPAIR_KINDS = {
    repair: { source: 'checklist_repair', prefix: 'Поломка' },
    cleaning: { source: 'checklist_cleaning', prefix: 'Прибирання' }
};

/** A breakage or cleaning task reported from a round item. The key makes a repeated request return the same task. */
async function createRoundRepair(db, createTask, { taskId, itemId, body = {}, user, scope, now = new Date() }) {
    const kind = Object.hasOwn(REPAIR_KINDS, body.kind) ? REPAIR_KINDS[body.kind] : null;
    if (!kind) throw checklistError('Вибери, що потрібно зробити.');
    if (!/^[\w-]{8,64}$/.test(String(body.key || ''))) throw checklistError('Онови сторінку й спробуй ще раз.');
    const title = checklistText(body.title, 180, true);
    const note = checklistText(body.note, 2000, true);
    const ownerId = checklistId(body.owner);
    const afterCommit = [];
    const repairId = await inTransaction(db, async client => {
        const locked = await lockRoundItem(client, { taskId, itemId, user, scope, now });
        const { round, item } = locked;
        const sourceId = `${item.id}:${body.key}`;
        const existing = (await client.query(
            `SELECT task.id FROM task_checklist_repairs link JOIN tasks task ON task.id = link.repair_task_id
             WHERE link.subtask_id = $1 AND task.source_id = $2`, [item.id, sourceId])).rows[0];
        if (existing) return existing.id;
        const { people } = await repairPeople(client, { ...locked, user, scope, now });
        if (!people.some(person => person.id === ownerId)) throw checklistError('Вибери відповідального зі списку.');
        const owner = await activeUser(client, [ownerId]);
        if (!owner) throw checklistError('Вибери відповідального зі списку.');
        await saveChecklistResult(client, item, 'issue', note, { addRepair: true, actorId: normalizeUserId(user) });
        const audience = roundTaskAudience();
        const repair = await createTask({
            title: `${kind.prefix} · ${title}`.slice(0, 200),
            description: `Пункт обходу: ${item.title}\n${note}`,
            date: round.round_date,
            assigned_to: owner.username,
            owner_user_id: owner.id,
            created_by: user.username,
            created_by_user_id: normalizeUserId(user),
            source_type: kind.source,
            source_module: 'task_checklist_repair',
            source_id: sourceId,
            task_mode: 'work',
            category: body.kind === 'repair' ? 'repair' : 'admin',
            ...audience.fields,
            businessContext: round.business_context,
            forceDuplicate: true
        }, { pool: client, afterCommit, ...audience.options });
        await attachChecklistRepair(client, item.id, repair.id, note);
        if (item.zone_id) await client.query('UPDATE tasks SET repair_zone_id = $2 WHERE id = $1', [repair.id, item.zone_id]);
        if (!isTestMode() && body.kind === 'repair') await addRepairObservers(client, repair, user, scope, false);
        return repair.id;
    });
    for (const notify of afterCommit) notify();
    return { repairId, round: await roundView(db, { taskId, user, scope, now }) };
}

module.exports = {
    CLOSED_STATUSES, QR_REPAIR_SOURCE, ROUND_SOURCE, activeUser, closeRoundItem, createRoundRepair, followRepair, inTransaction, kyivNow, loadRound, loadSettings, openableTasks,
    roundRepairPeople, roundView, runLocationRounds, scanLocation
};
