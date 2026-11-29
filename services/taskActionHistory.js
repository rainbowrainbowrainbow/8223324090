const { pool } = require('../db');
const { TASK_ACTION_TYPES } = require('./taskActionConstants');

const DEFAULT_TASK_SOURCE_SURFACE = 'manager_queue_task_execution_v2';
const PARTICIPANT_ID_FIELDS = {
    [TASK_ACTION_TYPES.CO_ASSIGNEES_UPDATED]: 'userIds',
    [TASK_ACTION_TYPES.OBSERVERS_UPDATED]: 'observerUserIds'
};

function actorSnapshot(actor = {}) {
    const userId = Number(actor?.id || actor?.userId || 0);
    const name = String(actor?.name || actor?.username || '').trim();
    return {
        actorUserId: Number.isInteger(userId) && userId > 0 ? userId : null,
        actorNameSnapshot: name || null
    };
}

function jsonOrNull(value) {
    if (value === undefined || value === null) return null;
    return JSON.stringify(value);
}

function summaryForAction(actionType) {
    switch (actionType) {
        case TASK_ACTION_TYPES.ACKNOWLEDGED:
            return 'Task acknowledged';
        case TASK_ACTION_TYPES.COMPLETED:
            return 'Task completed';
        case TASK_ACTION_TYPES.CANCELLED:
            return 'Task cancelled';
        case TASK_ACTION_TYPES.OWNER_REASSIGNED:
            return 'Task owner reassigned';
        case TASK_ACTION_TYPES.RESCHEDULED:
            return 'Task rescheduled';
        case TASK_ACTION_TYPES.STATUS_CHANGED:
            return 'Task status changed';
        case TASK_ACTION_TYPES.BOOKING_ACTION_LINKED:
            return 'Task linked to a booking action';
        case TASK_ACTION_TYPES.PRIORITY_CHANGED:
            return 'Task priority changed';
        case TASK_ACTION_TYPES.SNOOZED:
            return 'Task snoozed';
        case TASK_ACTION_TYPES.URGENT_COMMITMENT_SET:
            return 'Urgent task commitment set';
        case TASK_ACTION_TYPES.SUBTASK_COMPLETED:
            return 'Task subtask completed';
        case TASK_ACTION_TYPES.OBSERVERS_UPDATED:
            return 'Task observers updated';
        case TASK_ACTION_TYPES.CO_ASSIGNEES_UPDATED:
            return 'Task co-assignees updated';
        case TASK_ACTION_TYPES.SCHEDULED:
            return 'Task scheduled';
        case TASK_ACTION_TYPES.SCHEDULE_MOVED:
            return 'Task schedule moved';
        case TASK_ACTION_TYPES.SCHEDULE_MANUAL_OVERRIDE:
            return 'Task schedule manual override';
        case TASK_ACTION_TYPES.SCHEDULE_PROPOSAL_CREATED:
            return 'Task schedule proposal created';
        case TASK_ACTION_TYPES.SLOT_MISSED:
            return 'Task slot missed';
        case TASK_ACTION_TYPES.DISCIPLINE_PENALTY_APPLIED:
            return 'Task discipline penalty applied';
        case TASK_ACTION_TYPES.CREATED:
            return 'Task created';
        case TASK_ACTION_TYPES.CONTENT_UPDATED:
            return 'Task title or description updated';
        case TASK_ACTION_TYPES.AI_DRAFT_COMMITTED:
            return 'AI-assisted task draft committed';
        case TASK_ACTION_TYPES.AI_DRAFT_BUNDLE_COMMITTED:
            return 'AI-assisted task bundle committed';
        case TASK_ACTION_TYPES.COMMENTED:
            return 'Task comment added';
        default:
            return 'Task execution action';
    }
}

function normalizeHistoryRow(row = {}) {
    return {
        id: row.id,
        taskId: row.task_id,
        actionType: row.action_type,
        actor: {
            userId: row.actor_user_id || null,
            name: row.actor_name_snapshot || null
        },
        sourceSurface: row.source_surface || null,
        oldValue: row.old_value_json || null,
        newValue: row.new_value_json || null,
        meta: row.meta_json || null,
        summary: row.summary || summaryForAction(row.action_type),
        createdAt: row.created_at ? (row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at)) : null
    };
}

async function populateParticipantNames(events, query) {
    const changes = [];
    const userIds = new Set();
    for (const event of events) {
        const idField = PARTICIPANT_ID_FIELDS[event.actionType];
        if (!idField) continue;
        for (const key of ['oldValue', 'newValue']) {
            const value = event[key];
            if (!Array.isArray(value?.[idField]) || value.namesByUserId) continue;
            const ids = normalizeTaskIds(value[idField]).filter(id => id <= 2147483647);
            if (!ids.length) continue;
            changes.push({ event, key, ids });
            for (const id of ids) userIds.add(id);
        }
    }
    if (!userIds.size) return;

    const { rows } = await query.query(
        'SELECT id, name, username FROM users WHERE id = ANY($1::int[])',
        [[...userIds]]
    );
    const names = new Map(rows.map(user => [Number(user.id), user.name?.trim() || user.username?.trim() || null]));
    for (const { event, key, ids } of changes) {
        event[key] = {
            ...event[key],
            namesByUserId: Object.fromEntries(ids.map(id => [id, names.get(id) || null]))
        };
    }
}

async function logTaskActionEvent(event = {}, options = {}) {
    const taskId = Number(event.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
        throw new Error('taskId is required for task action history');
    }
    const actionType = String(event.actionType || '').trim();
    if (!Object.values(TASK_ACTION_TYPES).includes(actionType)) {
        throw new Error(`Unsupported task action type: ${actionType || 'missing'}`);
    }
    const actor = actorSnapshot(event.actor);
    const query = options.pool || pool;
    const change = { actionType, oldValue: event.oldValue, newValue: event.newValue };
    await populateParticipantNames([change], query);
    const result = await query.query(
        `INSERT INTO task_action_history (
            task_id, action_type, actor_user_id, actor_name_snapshot, source_surface,
            old_value_json, new_value_json, meta_json, summary
         ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)
         RETURNING *`,
        [
            taskId,
            actionType,
            actor.actorUserId,
            actor.actorNameSnapshot,
            event.sourceSurface || DEFAULT_TASK_SOURCE_SURFACE,
            jsonOrNull(change.oldValue),
            jsonOrNull(change.newValue),
            jsonOrNull(event.meta),
            event.summary || summaryForAction(actionType)
        ]
    );
    return normalizeHistoryRow(result.rows[0]);
}

async function logBulkTaskActionEvents(events, actor, query, bulk) {
    if (!events.length) return;
    const { actorUserId, actorNameSnapshot } = actorSnapshot(actor);
    const values = events.map(event => ({
        task_id: event.taskId,
        action_type: event.actionType,
        old_value: event.oldValue,
        new_value: event.newValue,
        summary: summaryForAction(event.actionType)
    }));
    await query.query(
        `INSERT INTO task_action_history (
            task_id, action_type, actor_user_id, actor_name_snapshot, source_surface,
            old_value_json, new_value_json, meta_json, summary
         )
         SELECT task_id, action_type, $2, $3, 'task_page', old_value, new_value, $4::jsonb, summary
         FROM jsonb_to_recordset($1::jsonb)
              AS event(task_id int, action_type text, old_value jsonb, new_value jsonb, summary text)`,
        [JSON.stringify(values), actorUserId, actorNameSnapshot, JSON.stringify({ route: 'tasks_bulk', bulk })]
    );
}

async function listTaskActionHistory(taskId, options = {}) {
    const id = Number(taskId);
    if (!Number.isInteger(id) || id <= 0) {
        throw new Error('Valid taskId is required');
    }
    const limit = Math.max(1, Math.min(Number(options.limit) || 10, 50));
    const query = options.pool || pool;
    const result = await query.query(
        `SELECT *
         FROM task_action_history
         WHERE task_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [id, limit]
    );
    const events = result.rows.map(normalizeHistoryRow);
    // Older participant events stored IDs only. Resolve them in one batch for this page.
    await populateParticipantNames(events, query);
    return events;
}

function normalizeTaskIds(taskIds = []) {
    return [...new Set(
        (Array.isArray(taskIds) ? taskIds : [])
            .map(value => Number(value))
            .filter(value => Number.isInteger(value) && value > 0)
    )];
}

async function listLatestTaskPostponementEvents(taskIds, options = {}) {
    const ids = normalizeTaskIds(taskIds);
    if (!ids.length) return new Map();

    const query = options.pool || pool;
    const result = await query.query(
        `SELECT DISTINCT ON (h.task_id) h.*
         FROM task_action_history h
         WHERE h.task_id = ANY($1::int[])
           AND h.action_type = $2
           AND h.meta_json->>'countsAsPostponement' = 'true'
           AND LOWER(COALESCE(h.meta_json->>'mutationKind', '')) NOT IN ('snooze', 'technical_correction')
           AND NOT EXISTS (SELECT 1 FROM task_action_history undo
               WHERE undo.task_id = h.task_id AND undo.meta_json->>'undoOfEventId' = h.id::text)
         ORDER BY h.task_id, h.created_at DESC, h.id DESC`,
        [ids, TASK_ACTION_TYPES.RESCHEDULED]
    );

    return new Map(
        result.rows
            .map(normalizeHistoryRow)
            .map(event => [Number(event.taskId), event])
    );
}

module.exports = {
    DEFAULT_TASK_SOURCE_SURFACE,
    TASK_ACTION_TYPES,
    listLatestTaskPostponementEvents,
    listTaskActionHistory,
    logBulkTaskActionEvents,
    logTaskActionEvent
};
