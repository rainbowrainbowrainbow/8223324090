'use strict';

/**
 * Repairs made from chat messages. One message has one repair for everybody: parallel requests wait on
 * the same advisory lock and the later ones receive the task that the first one created.
 */

const { createLogger } = require('../utils/logger');
const { isTestMode } = require('./locationRoundTestMode');
const { addRepairObservers, checklistError, checklistText } = require('./taskChecklists');
const { inTransaction, kyivNow, openableTasks } = require('./locationRounds');
const { canReadParkChatChannel } = require('./parkChatAccess');
const { chatMessageIdSql, listRepairZones, parseRepairZone } = require('./repairs');
const { listTaskOwnerCandidates, taskPersonLabel } = require('./taskExecution');
const { logTaskActionEvent, TASK_ACTION_TYPES } = require('./taskActionHistory');
const { emitTaskAssignedToOwner } = require('./taskNotifications');
const { addDays, kyivWallTimeToUtc } = require('./taskScheduling');
const { canUseTaskRouteCapability, normalizeUserId } = require('./taskPolicy');
const { taskIsRepairSql } = require('./taskTaxonomy');
const { zoneResponsible } = require('./workZones');

const log = createLogger('ChatRepairs');
const BUSINESS = 'event_genix';
const SCOPE = Object.freeze({ businessContext: BUSINESS, activeContext: BUSINESS, requestedContext: BUSINESS });
const SOURCE = 'chat_message';
const MAX_MESSAGES = 200;
const MAX_TITLE = 200;
const END_OF_WORKDAY = '18:00';
const STATES = { in_progress: 'working', done: 'done', archived: 'done', cancelled: 'cancelled' };

const positiveInt = value => {
    const id = /^\d+$/.test(String(value ?? '')) ? Number(value) : 0;
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

// Private tasks never reach the card: everyone in the channel sees it.
const SHARED_REPAIR_SQL = `t.source_type = '${SOURCE}' AND t.visibility = 'team' AND ${taskIsRepairSql('t')}
    AND COALESCE(t.business_context, '${BUSINESS}') = '${BUSINESS}'`;

function titleFromMessage(text) {
    const title = String(text || '').replace(/@[\p{L}\d_.-]+/gu, ' ').replace(/\s+/g, ' ').replace(/^[\s,.:;–—-]+/, '').trim();
    return title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…` : title;
}

/** Reads «сьогодні», «завтра» and «до 15:00» as Kyiv time. Returns YYYY-MM-DDTHH:MM or null when the text names no future term. */
function deadlineFromMessage(text, now = new Date()) {
    const words = String(text || '').toLowerCase();
    const time = words.match(/(?<![\p{L}\d])(?:до|о|об|на|в)\s+([01]?\d|2[0-3])[:.]([0-5]\d)(?![\d.])/u);
    const day = words.match(/(?<!\p{L})(сьогодні|завтра|післязавтра)(?!\p{L})/u)?.[1];
    if (!time && !day) return null;
    const clock = kyivNow(now);
    const date = addDays(clock.date, { завтра: 1, післязавтра: 2 }[day] || 0);
    const at = time ? `${time[1].padStart(2, '0')}:${time[2]}` : END_OF_WORKDAY;
    return date === clock.date && at <= clock.time ? null : `${date}T${at}`;
}

function readDeadline(value, now) {
    if (value === undefined || value === null || value === '') return null;
    const [, date, hours, minutes] = String(value).match(/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/) || [];
    const at = date && addDays(date, 0) === date ? kyivWallTimeToUtc(date, Number(hours) * 60 + Number(minutes)) : null;
    if (!at) throw checklistError('Вибери дату й час терміну.');
    if (at <= now) throw checklistError('Цей термін уже минув. Вибери пізніший.');
    return { date, at };
}

async function loadMessage(db, messageId) {
    const { rows: [message] } = await db.query(
        `SELECT id, channel_id, content FROM chat_messages
         WHERE id = $1 AND deleted_at IS NULL AND is_scheduled IS NOT TRUE AND (expires_at IS NULL OR expires_at > NOW())`, [messageId]);
    return message || null;
}

async function isRepairChannel(db, channelId) {
    if (isTestMode()) return false;
    const { rows } = await db.query(
        'SELECT 1 FROM location_round_settings WHERE business_context = $1 AND repair_channel_id = $2', [BUSINESS, channelId]);
    return rows.length > 0;
}

// The whole team sees the task, so a message of any other chat never becomes one: that chat may be private.
async function assertRepairChannel(db, channelId) {
    if (!await isRepairChannel(db, channelId)) {
        throw checklistError('Ремонт можна створити лише в каналі для поломок.', 409, 'REPAIR_CHANNEL_REQUIRED');
    }
}

// A cancelled repair is shown but does not stop a new one.
async function listMessageRepairs(db, channelId, messageIds) {
    if (!messageIds.length) return [];
    const { rows } = await db.query(
        `SELECT DISTINCT ON (message.id) message.id AS message_id, t.id, t.title, t.status, t.deadline AT TIME ZONE 'UTC' AS deadline, t.assigned_to,
                COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name
         FROM chat_messages message
         JOIN tasks t ON t.source_id::text = message.id::text AND ${SHARED_REPAIR_SQL}
         LEFT JOIN users owner ON owner.id = t.owner_user_id
         WHERE message.channel_id = $1 AND message.id = ANY($2::bigint[]) AND message.deleted_at IS NULL
         ORDER BY message.id, (t.status = 'cancelled'), t.id`,
        [channelId, messageIds]);
    return rows;
}

async function repairCards(db, { channelId, messageIds, user }) {
    const rows = await listMessageRepairs(db, channelId, messageIds);
    const openable = await openableTasks(db, rows.map(row => row.id), user, SCOPE);
    return rows.map(row => ({
        messageId: Number(row.message_id),
        taskId: row.id,
        title: row.title,
        state: STATES[row.status] || 'new',
        owner: row.owner_name || row.assigned_to || null,
        deadline: row.deadline,
        canOpen: openable.has(row.id)
    }));
}

async function channelRepairs(db, { channelId, messageIds, user }) {
    const ids = [...new Set(String(messageIds || '').split(',').map(positiveInt).filter(Boolean))].slice(0, MAX_MESSAGES);
    return {
        isRepairChannel: await isRepairChannel(db, channelId),
        canCreate: canUseTaskRouteCapability(user, 'create'),
        repairs: await repairCards(db, { channelId, messageIds: ids, user })
    };
}

const zonePeople = (db, zoneId, user) => zoneResponsible(db, {
    task: { task_mode: 'work', visibility: 'team' }, item: { zone_id: zoneId, title: '' },
    user, businessScope: SCOPE, businessContext: BUSINESS
});

async function repairDraft(db, { message, user, now = new Date() }) {
    const [existing] = await repairCards(db, { channelId: message.channel_id, messageIds: [message.id], user });
    if (existing && existing.state !== 'cancelled') return { repair: existing };
    await assertRepairChannel(db, message.channel_id);
    const people = new Map((await listTaskOwnerCandidates({ actor: user, businessScope: SCOPE, pool: db }))
        .map(person => [person.id, { id: person.id, name: taskPersonLabel(person), always: true }]));
    const zones = [];
    for (const zone of await listRepairZones(db, BUSINESS)) {
        const responsible = await zonePeople(db, zone.id, user);
        for (const person of responsible.people) {
            if (!people.has(person.id)) people.set(person.id, { id: person.id, name: person.label, always: false });
        }
        zones.push({ ...zone, ownerUserId: responsible.defaultOwnerId, people: responsible.people.map(person => person.id) });
    }
    const { rows: mentioned } = await db.query(
        `SELECT users.id, users.name, users.username FROM chat_mentions mention JOIN users ON users.id = mention.user_id
         WHERE mention.message_id = $1 ORDER BY mention.user_id`, [message.id]);
    // Somebody who may be chosen only through a zone brings that zone along, when there is just one.
    const zoneOf = person => {
        const own = zones.filter(zone => zone.people.includes(person.id));
        return own.length === 1 ? own[0].id : null;
    };
    const owner = mentioned.find(person => people.get(person.id)?.always || zoneOf(person));
    return {
        repair: null,
        draft: {
            title: titleFromMessage(message.content),
            deadline: deadlineFromMessage(message.content, now),
            ownerUserId: owner?.id || null,
            repairZoneId: owner ? zoneOf(owner) : null,
            unavailable: owner ? [] : mentioned.map(taskPersonLabel)
        },
        people: [...people.values()],
        zones
    };
}

/** Takes the per-message lock until the transaction ends and returns the repair everybody shares, if there is one. */
async function lockMessageRepair(client, messageId) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`chat_message_repair:${BUSINESS}:${messageId}`]);
    const { rows: [task] } = await client.query(
        `SELECT t.*, COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_display_name
         FROM tasks t LEFT JOIN users owner ON owner.id = t.owner_user_id
         WHERE t.source_id::text = $1 AND ${SHARED_REPAIR_SQL} AND t.status IS DISTINCT FROM 'cancelled'
         ORDER BY t.id LIMIT 1`, [String(messageId)]);
    return task || null;
}

async function chooseOwner(db, { user, ownerUserId, zoneId }) {
    if (!ownerUserId) return null;
    const allowed = (await listTaskOwnerCandidates({ actor: user, businessScope: SCOPE, pool: db })).some(person => person.id === ownerUserId)
        || (zoneId && (await zonePeople(db, zoneId, user)).people.some(person => person.id === ownerUserId));
    const { rows: [owner] } = allowed
        ? await db.query('SELECT id, username FROM users WHERE id = $1 AND is_active IS DISTINCT FROM FALSE', [ownerUserId]) : { rows: [] };
    if (!owner) throw checklistError('Цю людину не можна призначити. Вибери іншу зі списку.', 409, 'REPAIR_OWNER_INVALID');
    return owner;
}

async function createMessageRepair(db, createTask, { message, user, body = {}, now = new Date() }) {
    const afterCommit = [];
    const result = await inTransaction(db, async client => {
        const existing = await lockMessageRepair(client, message.id);
        if (existing) return { created: false, task: existing };
        await assertRepairChannel(client, message.channel_id);
        const title = checklistText(body.title, MAX_TITLE, true);
        const deadline = readDeadline(body.deadline, now);
        const zoneId = await parseRepairZone(client, body, { category: 'repair', businessContext: BUSINESS }) || null;
        const owner = await chooseOwner(client, { user, ownerUserId: positiveInt(body.ownerUserId), zoneId });
        const task = await createTask({
            title,
            description: message.content ? `Повідомлення з чату: ${message.content}`.slice(0, 2000) : 'Створено з повідомлення чату.',
            date: deadline?.date || kyivNow(now).date,
            deadline: deadline?.at.toISOString() || null,
            assigned_to: owner?.username || null,
            owner_user_id: owner?.id || null,
            created_by: user.username,
            created_by_user_id: normalizeUserId(user),
            source_type: SOURCE,
            source_id: String(message.id),
            category: 'repair',
            task_mode: 'work',
            visibility: 'team',
            businessContext: BUSINESS,
            forceDuplicate: true
        }, { pool: client, afterCommit });
        if (zoneId) await client.query('UPDATE tasks SET repair_zone_id = $2 WHERE id = $1', [task.id, zoneId]);
        const observer = await addRepairObservers(client, task, user, SCOPE, false);
        await logTaskActionEvent({
            taskId: task.id, actionType: TASK_ACTION_TYPES.CREATED, actor: user, sourceSurface: 'chat', oldValue: null,
            newValue: { taskId: task.id }, meta: { route: 'chat_repair_create', messageId: Number(message.id) }, summary: 'Task created'
        }, { pool: client });
        return { created: true, task, warning: observer?.message || null };
    });
    for (const effect of afterCommit) await effect();
    if (result.created) {
        emitTaskAssignedToOwner(result.task, user, { assignmentEvent: 'created', source: 'routes/chat-repairs' });
        broadcastRepair(message.channel_id, message.id);
    }
    const [repair] = await repairCards(db, { channelId: message.channel_id, messageIds: [message.id], user });
    return { created: result.created, warning: result.warning || null, repair };
}

// The event carries no task text: every client reads the card through its own access.
function broadcastRepair(channelId, messageId) {
    const failed = error => log.warn('Repair card refresh was not sent', { code: error.code });
    try {
        const { broadcastToChannel } = require('./websocket');
        Promise.resolve(broadcastToChannel(Number(channelId), 'chat:repair', { channelId: Number(channelId), messageId: Number(messageId) })).catch(failed);
    } catch (error) { failed(error); }
}

async function refreshRepairCards(db, taskIds) {
    const ids = [...new Set(taskIds.map(positiveInt).filter(Boolean))];
    if (!ids.length) return;
    try {
        const { rows } = await db.query(
            `SELECT message.id, message.channel_id FROM tasks t JOIN chat_messages message ON message.id = ${chatMessageIdSql('t')}
             WHERE t.id = ANY($1::int[]) AND ${SHARED_REPAIR_SQL}`, [ids]);
        rows.forEach(row => broadcastRepair(row.channel_id, row.id));
    } catch (error) {
        log.warn('Repair card refresh failed', { code: error.code });
    }
}

/** The live message, only when this person may read its channel. */
async function readableMessage(db, user, messageId) {
    const id = positiveInt(messageId);
    const message = id && await loadMessage(db, id);
    return message && await canReadParkChatChannel(db, user, message.channel_id) ? message : null;
}

/** Any successful change of a task made from a chat message refreshes its card for everyone in the channel. */
function refreshCardsAfterChange(db) {
    return (req, res, next) => {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
            const id = req.path.match(/^\/(\d+)(?:\/|$)/)?.[1];
            const ids = id ? [id] : req.path === '/bulk' ? [].concat(req.body?.taskIds || req.body?.ids || []).slice(0, MAX_MESSAGES) : [];
            if (ids.length) res.on('finish', () => { if (res.statusCode < 400) void refreshRepairCards(db, ids); });
        }
        next();
    };
}

module.exports = {
    broadcastRepair, channelRepairs, createMessageRepair, deadlineFromMessage, lockMessageRepair, positiveInt, readableMessage,
    refreshCardsAfterChange, repairDraft, titleFromMessage
};
