'use strict';

// «Відкрити період» (Г21): a schedule editor asks to reopen past days. Each approver gets one
// private «Мій день» task, the first decision wins, and an approval opens those days for the
// requester for 24 hours (services/scheduleDayLock.js reads the grant). No push, no KPI effect.

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { settingsCache } = require('./cache');
const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');
const { loadScheduleServerToday } = require('./scheduleDayLock');

const SCHEDULE_UNLOCK_APPROVERS_KEY = 'schedule_unlock_approvers';
const SCHEDULE_UNLOCK_SOURCE_TYPE = 'schedule_unlock_request';
const SCHEDULE_UNLOCK_SOURCE_MODULE = 'schedule_unlock';
const SCHEDULE_UNLOCK_GRANT_HOURS = 24;
const SCHEDULE_UNLOCK_MAX_DAYS = 31;
const SCHEDULE_UNLOCK_REASON_MAX = 500;
const SCHEDULE_SUPERVISE_ACTION = 'hr.schedule.supervise';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

class ScheduleUnlockError extends Error {
    constructor(code, message, status = 400, details = null) {
        super(message);
        this.name = 'ScheduleUnlockError';
        this.code = code;
        this.status = status;
        this.details = details;
    }
}

function userIdOf(user) {
    const id = Number(user?.id ?? user?.userId ?? 0);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function userLabelOf(user) {
    return String(user?.name || user?.username || '').trim() || `#${userIdOf(user) || '?'}`;
}

function isValidDate(value) {
    if (!DATE_RE.test(String(value || ''))) return false;
    const parsed = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function daySpan(from, to) {
    return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1;
}

function formatUnlockRange(from, to) {
    const short = value => `${value.slice(8, 10)}.${value.slice(5, 7)}`;
    return from === to ? short(from) : `${short(from)}–${short(to)}`;
}

// Validates the asked range: real dates, from ≤ to, at most 31 days, all strictly before today.
function normalizeUnlockRange(input = {}, today) {
    const dateFrom = String(input.dateFrom ?? input.date_from ?? '').trim();
    const dateTo = String(input.dateTo ?? input.date_to ?? dateFrom).trim() || dateFrom;
    if (!isValidDate(dateFrom) || !isValidDate(dateTo)) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_INVALID_RANGE', 'Вкажіть дні, які треба відкрити.');
    }
    if (dateTo < dateFrom) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_INVALID_RANGE', 'Кінець періоду раніше за початок.');
    }
    if (daySpan(dateFrom, dateTo) > SCHEDULE_UNLOCK_MAX_DAYS) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_RANGE_TOO_LONG', `Можна відкрити не більше ${SCHEDULE_UNLOCK_MAX_DAYS} днів за раз.`);
    }
    if (dateTo >= today) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_NOT_PAST', 'Сьогодні й майбутні дні вже відкриті — запит потрібен лише для минулих днів.');
    }
    const reason = String(input.reason ?? '').trim().slice(0, SCHEDULE_UNLOCK_REASON_MAX);
    if (!reason) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_REASON_REQUIRED', 'Напишіть, навіщо відкрити ці дні.');
    }
    return { dateFrom, dateTo, reason };
}

// Holders of hr.schedule.supervise in the business. The registry gives that right no default
// roles, so the explicit membership grant is the whole rule, as park_schedule_task_supervisors().
async function loadScheduleUnlockApproverCandidates(db, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const result = await db.query(
        `SELECT DISTINCT u.id,
                COALESCE(
                    (SELECT s.name::text FROM employee_profiles ep
                     JOIN staff s ON s.id = ep.staff_id AND s.is_active IS TRUE
                     WHERE ep.user_id = u.id AND ep.is_active IS TRUE
                     ORDER BY ep.id LIMIT 1),
                    NULLIF(btrim(u.name), ''),
                    u.username
                )::text AS name
         FROM business_memberships bm
         JOIN users u ON u.id = bm.user_id AND u.is_active IS TRUE
         JOIN businesses b ON b.id = bm.business_id AND b.organization_id = bm.organization_id
         JOIN organizations o ON o.id = b.organization_id AND o.status = 'active'
         JOIN organization_memberships om ON om.user_id = u.id AND om.organization_id = o.id AND om.is_active IS TRUE
         WHERE b.context_key = $1 AND b.status = 'active' AND b.access_mode = 'membership'
           AND bm.is_active IS TRUE AND bm.role IS DISTINCT FROM 'guest'
           AND $2 = ANY(COALESCE(bm.action_allowlist, '{}'::text[]))
           AND NOT ($2 = ANY(COALESCE(bm.action_denylist, '{}'::text[])))
         ORDER BY name, u.id`,
        [businessContext, SCHEDULE_SUPERVISE_ACTION]
    );
    return (result?.rows || []).map(row => ({ id: Number(row.id), name: String(row.name || '') }));
}

function normalizeApproverIds(value) {
    const list = Array.isArray(value) ? value : [];
    return [...new Set(list.map(Number).filter(id => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
}

async function loadScheduleUnlockApproverSettings(db) {
    const cached = settingsCache.get(SCHEDULE_UNLOCK_APPROVERS_KEY);
    let raw = cached;
    if (cached === null) {
        const result = await db.query('SELECT value FROM settings WHERE key = $1', [SCHEDULE_UNLOCK_APPROVERS_KEY]);
        raw = result?.rows?.[0]?.value || '';
        settingsCache.set(SCHEDULE_UNLOCK_APPROVERS_KEY, raw);
    }
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
    return {
        userIds: normalizeApproverIds(parsed?.userIds),
        updatedAt: parsed?.updatedAt || null,
        updatedBy: parsed?.updatedBy || null
    };
}

// The list only chooses who is asked among the right's holders; it never grants the right.
async function saveScheduleUnlockApproverSettings(db, userIds, actor = null, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const ids = normalizeApproverIds(userIds);
    const candidates = await loadScheduleUnlockApproverCandidates(db, businessContext);
    const allowed = new Set(candidates.map(candidate => candidate.id));
    const outside = ids.filter(id => !allowed.has(id));
    if (outside.length) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_APPROVER_NOT_SUPERVISOR',
            'Погоджувачем може бути лише людина з правом «Нагляд за заповненням графіка».', 400, { userIds: outside });
    }
    const payload = { userIds: ids, updatedAt: new Date().toISOString(), updatedBy: actor || null };
    await db.query(
        `INSERT INTO settings (key, value)
         VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = $2`,
        [SCHEDULE_UNLOCK_APPROVERS_KEY, JSON.stringify(payload)]
    );
    settingsCache.invalidate(SCHEDULE_UNLOCK_APPROVERS_KEY);
    return payload;
}

// Who gets a task: the chosen holders, or every holder when nothing is chosen (or no chosen
// person still holds the right). The requester never approves their own request.
async function resolveScheduleUnlockApprovers(db, { businessContext = DEFAULT_BUSINESS_CONTEXT, excludeUserId = null } = {}) {
    const [candidates, settings] = await Promise.all([
        loadScheduleUnlockApproverCandidates(db, businessContext),
        loadScheduleUnlockApproverSettings(db)
    ]);
    const chosen = new Set(settings.userIds);
    const picked = candidates.filter(candidate => chosen.has(candidate.id));
    const approvers = picked.length ? picked : candidates;
    return approvers.filter(approver => approver.id !== excludeUserId);
}

function mapUnlockRequest(row) {
    if (!row) return null;
    const date = value => (value instanceof Date
        ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
        : String(value || '').slice(0, 10)) || null;
    return {
        id: Number(row.id),
        status: row.status,
        requesterUserId: Number(row.requester_user_id),
        dateFrom: date(row.date_from),
        dateTo: date(row.date_to),
        reason: row.reason || '',
        decidedByUserId: row.decided_by_user_id ? Number(row.decided_by_user_id) : null,
        decidedAt: row.decided_at || null,
        expiresAt: row.expires_at || null,
        createdAt: row.created_at || null
    };
}

async function writeUnlockAudit(db, action, user, details, ip = null) {
    await db.query(
        `INSERT INTO hr_audit_log (action, staff_id, performed_by, details, ip_address)
         VALUES ($1, NULL, $2, $3, $4)`,
        [action, String(user?.username || userIdOf(user) || 'system').slice(0, 50), JSON.stringify(details), ip ? String(ip).slice(0, 45) : null]
    );
}

async function withTransaction(db, work) {
    const client = typeof db.connect === 'function' ? await db.connect() : db;
    const owned = client !== db;
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally {
        if (owned) client.release?.();
    }
}

async function createScheduleUnlockRequest(db, input = {}) {
    const user = input.user || null;
    const requesterId = userIdOf(user);
    if (!requesterId) throw new ScheduleUnlockError('SCHEDULE_UNLOCK_USER_REQUIRED', 'Потрібен вхід у систему.', 401);
    const businessContext = input.businessContext || DEFAULT_BUSINESS_CONTEXT;
    const createTask = input.createTask || require('./taskEngine').createTask;
    return withTransaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [`${SCHEDULE_UNLOCK_SOURCE_TYPE}:${requesterId}`]);
        const today = await loadScheduleServerToday(client);
        const range = normalizeUnlockRange(input, today);
        const duplicate = await client.query(
            `SELECT * FROM schedule_unlock_requests
             WHERE requester_user_id = $1 AND status = 'pending'
               AND date_from = $2::date AND date_to = $3::date
             ORDER BY id LIMIT 1`,
            [requesterId, range.dateFrom, range.dateTo]
        );
        if (duplicate.rows[0]) return { request: mapUnlockRequest(duplicate.rows[0]), approvers: [], existing: true };
        const approvers = await resolveScheduleUnlockApprovers(client, { businessContext, excludeUserId: requesterId });
        if (!approvers.length) {
            throw new ScheduleUnlockError('SCHEDULE_UNLOCK_NO_APPROVERS',
                'Немає кому погодити запит: у налаштуваннях не вказано погоджувачів графіка.', 409);
        }
        const inserted = await client.query(
            `INSERT INTO schedule_unlock_requests (business_context, requester_user_id, date_from, date_to, reason)
             VALUES ($1, $2, $3::date, $4::date, $5)
             RETURNING *`,
            [businessContext, requesterId, range.dateFrom, range.dateTo, range.reason]
        );
        const request = mapUnlockRequest(inserted.rows[0]);
        const requesterLabel = userLabelOf(user);
        const rangeLabel = formatUnlockRange(range.dateFrom, range.dateTo);
        for (const approver of approvers) {
            await createTask({
                businessContext,
                title: `Відкрити минулі дні графіка ${rangeLabel}: просить ${requesterLabel}`,
                description: `Причина: ${range.reason}\nПісля погодження ці дні відкриються для ${requesterLabel} на ${SCHEDULE_UNLOCK_GRANT_HOURS} год. Перший, хто вирішить, закриває запит для всіх.`,
                date: today,
                priority: 'normal',
                assigned_to: approver.name,
                owner: approver.name,
                owner_user_id: approver.id,
                created_by: 'schedule-unlock-request',
                task_type: 'human',
                task_mode: 'work',
                task_kind: 'routine',
                visibility: 'private',
                workflow_state: 'todo',
                category: 'admin',
                source_type: SCHEDULE_UNLOCK_SOURCE_TYPE,
                source_id: `${request.id}:${approver.id}`,
                source_module: SCHEDULE_UNLOCK_SOURCE_MODULE,
                control_meta: {
                    scheduleUnlock: {
                        requestId: request.id,
                        dateFrom: range.dateFrom,
                        dateTo: range.dateTo,
                        requesterUserId: requesterId,
                        requesterName: requesterLabel
                    }
                },
                duplicateMode: 'skip'
            }, {
                pool: client,
                skipNotifications: true,
                skipHermesOutbox: true
            });
        }
        await writeUnlockAudit(client, 'schedule_unlock_requested', user, {
            requestId: request.id, dateFrom: range.dateFrom, dateTo: range.dateTo, reason: range.reason,
            approverUserIds: approvers.map(approver => approver.id)
        }, input.ip);
        return { request, approvers, existing: false };
    });
}

// First decision wins: the request row is locked, a second decision gets 409 with the outcome.
async function decideScheduleUnlockRequest(db, input = {}) {
    const user = input.user || null;
    const deciderId = userIdOf(user);
    const requestId = Number(input.requestId);
    const decision = input.decision;
    if (!deciderId) throw new ScheduleUnlockError('SCHEDULE_UNLOCK_USER_REQUIRED', 'Потрібен вхід у систему.', 401);
    if (!Number.isInteger(requestId) || requestId <= 0) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_NOT_FOUND', 'Запит не знайдено.', 404);
    }
    if (!['approve', 'reject'].includes(decision)) {
        throw new ScheduleUnlockError('SCHEDULE_UNLOCK_INVALID_DECISION', 'Оберіть: відкрити чи відхилити.');
    }
    return withTransaction(db, async client => {
        const found = await client.query('SELECT * FROM schedule_unlock_requests WHERE id = $1 FOR UPDATE', [requestId]);
        const row = found.rows[0];
        if (!row) throw new ScheduleUnlockError('SCHEDULE_UNLOCK_NOT_FOUND', 'Запит не знайдено.', 404);
        if (row.status !== 'pending') {
            throw new ScheduleUnlockError('SCHEDULE_UNLOCK_ALREADY_DECIDED',
                row.status === 'approved' ? 'Запит уже погоджено.' : 'Запит уже відхилено.', 409,
                { request: mapUnlockRequest(row) });
        }
        // Only an approver who was asked may decide: the task is the narrowing of the right.
        const asked = await client.query(
            `SELECT id FROM tasks WHERE source_type = $1 AND source_id = $2 AND owner_user_id = $3 LIMIT 1`,
            [SCHEDULE_UNLOCK_SOURCE_TYPE, `${requestId}:${deciderId}`, deciderId]
        );
        if (!asked.rows[0]) {
            throw new ScheduleUnlockError('SCHEDULE_UNLOCK_NOT_APPROVER', 'Цей запит адресовано іншим погоджувачам.', 403);
        }
        const approved = decision === 'approve';
        const updated = await client.query(
            `UPDATE schedule_unlock_requests
             SET status = $2, decided_by_user_id = $3, decided_at = NOW(),
                 expires_at = CASE WHEN $4::boolean THEN NOW() + make_interval(hours => $5::int) ELSE NULL END,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [requestId, approved ? 'approved' : 'rejected', deciderId, approved, SCHEDULE_UNLOCK_GRANT_HOURS]
        );
        const request = mapUnlockRequest(updated.rows[0]);
        const closed = await client.query(
            `UPDATE tasks SET status = 'done', workflow_state = 'done', completed_at = NOW() AT TIME ZONE 'UTC',
                 updated_at = NOW(), version = COALESCE(version, 1) + 1
             WHERE source_type = $1 AND source_id LIKE $2 AND archived_at IS NULL
               AND status NOT IN ('done', 'cancelled', 'archived')
             RETURNING id, status`,
            [SCHEDULE_UNLOCK_SOURCE_TYPE, `${requestId}:%`]
        );
        for (const task of closed.rows) {
            await logTaskActionEvent({
                taskId: task.id, actor: user, sourceSurface: 'schedule_unlock_decision',
                actionType: TASK_ACTION_TYPES.STATUS_CHANGED,
                oldValue: { status: 'todo' }, newValue: { status: 'done', reason: `schedule_unlock_${request.status}` }
            }, { pool: client });
        }
        await writeUnlockAudit(client, approved ? 'schedule_unlock_approved' : 'schedule_unlock_rejected', user, {
            requestId, requesterUserId: request.requesterUserId, dateFrom: request.dateFrom, dateTo: request.dateTo,
            expiresAt: request.expiresAt
        }, input.ip);
        return { request };
    });
}

module.exports = {
    SCHEDULE_UNLOCK_APPROVERS_KEY,
    SCHEDULE_UNLOCK_SOURCE_TYPE,
    SCHEDULE_UNLOCK_SOURCE_MODULE,
    SCHEDULE_UNLOCK_GRANT_HOURS,
    SCHEDULE_UNLOCK_MAX_DAYS,
    ScheduleUnlockError,
    normalizeUnlockRange,
    loadScheduleUnlockApproverCandidates,
    loadScheduleUnlockApproverSettings,
    saveScheduleUnlockApproverSettings,
    resolveScheduleUnlockApprovers,
    createScheduleUnlockRequest,
    decideScheduleUnlockRequest
};
