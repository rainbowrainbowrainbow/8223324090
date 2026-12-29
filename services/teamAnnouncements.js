'use strict';

/**
 * services/teamAnnouncements.js — internal team announcements (dashboard П-5 = C, D-06; personal delivery: idea 25).
 *
 * Owner and HR (registry action `team.announcements.publish`) post short notes for the team of one
 * business. A post is read by everyone in its audience roles (empty audience = everyone) while it is
 * live: not archived, started, not ended. The park speaker promo table `announcements` is a different
 * thing and is not read here.
 *
 * A post goes to each reader in the personal «CRM» conversation (services/chatCards/personalAnnouncement.js), where
 * they press «Ознайомився». There is no dashboard block. Spec: docs/specs/crm-personal-chat.md
 */

const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
const { normalizeRoleList } = require('./accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT, pushBusinessScopeCondition, normalizeBusinessContext } = require('./businessContext');
const { professionLabel } = require('./dashboardPeople');

const PUBLISH_ACTION = 'team.announcements.publish';
const TITLE_MAX = 160;
const BODY_MAX = 4000;
const MAX_WINDOW_DAYS = 366;
const REMINDER_GAP_MINUTES = 10;
const LIST_LIMIT_MAX = 50;
// Made by the page for one attempt to publish; team_announcements.request_key is VARCHAR(64).
const REQUEST_KEY = /^[A-Za-z0-9-]{8,64}$/;

const ROLE_SET = new Set(ROLE_HIERARCHY);

class TeamAnnouncementError extends Error {
    constructor(code, message, status = 400, details = null) {
        super(message);
        this.code = code;
        this.status = status;
        this.details = details;
    }
}

// Roles whose shared profession label would repeat in the audience picker.
const AUDIENCE_LABEL_OVERRIDES = Object.freeze({ head_chef: 'Шеф-кухар', head_pastry: 'Шеф-кондитер', maintenance: 'Технічна служба' });

function roleLabel(role) {
    return AUDIENCE_LABEL_OVERRIDES[role] || professionLabel(role) || role;
}

function audienceOptions() {
    // Highest roles first, which is how the publish modal lists them.
    return [...ROLE_HIERARCHY].reverse().map(role => ({ role, label: roleLabel(role) }));
}

function parseInstant(value, field, errors) {
    if (value === undefined || value === null || value === '') return null;
    const date = value instanceof Date ? value : new Date(String(value));
    if (Number.isNaN(date.getTime())) {
        errors.push({ field, code: 'invalid_date', message: 'Невірна дата' });
        return null;
    }
    return date;
}

/**
 * Validate a publish request. Returns { value, errors }; the caller answers 400 when errors is not empty.
 */
function normalizeAnnouncementInput(input = {}, { now = new Date() } = {}) {
    const errors = [];
    const title = typeof input.title === 'string' ? input.title.trim().replace(/\s+/g, ' ') : '';
    const body = typeof input.body === 'string' ? input.body.replace(/\r\n/g, '\n').trim() : '';
    if (!title) errors.push({ field: 'title', code: 'required', message: 'Вкажіть заголовок' });
    if (title.length > TITLE_MAX) errors.push({ field: 'title', code: 'too_long', message: `Заголовок до ${TITLE_MAX} символів` });
    if (body.length > BODY_MAX) errors.push({ field: 'body', code: 'too_long', message: `Текст до ${BODY_MAX} символів` });

    let audienceRoles = [];
    const rawAudience = input.audienceRoles ?? input.audience_roles ?? input.audience;
    if (rawAudience === 'all' || rawAudience === undefined || rawAudience === null) {
        audienceRoles = [];
    } else if (Array.isArray(rawAudience)) {
        const cleaned = Array.from(new Set(rawAudience.map(role => String(role || '').trim()).filter(Boolean)));
        const unknown = cleaned.filter(role => !ROLE_SET.has(role));
        if (unknown.length) errors.push({ field: 'audienceRoles', code: 'unknown_role', message: 'Невідома роль в аудиторії', roles: unknown });
        audienceRoles = cleaned.filter(role => ROLE_SET.has(role));
        if (!cleaned.length) errors.push({ field: 'audienceRoles', code: 'required', message: 'Оберіть хоча б одну роль або «Усі»' });
    } else {
        errors.push({ field: 'audienceRoles', code: 'invalid', message: 'Аудиторія: список ролей або «all»' });
    }

    const startsAt = parseInstant(input.startsAt ?? input.starts_at, 'startsAt', errors) || now;
    const endsAt = parseInstant(input.endsAt ?? input.ends_at, 'endsAt', errors);
    if (endsAt && endsAt <= startsAt) errors.push({ field: 'endsAt', code: 'before_start', message: 'Кінець має бути пізніше початку' });
    if (endsAt && endsAt <= now) errors.push({ field: 'endsAt', code: 'in_past', message: 'Кінець уже минув' });
    if (endsAt && endsAt.getTime() - startsAt.getTime() > MAX_WINDOW_DAYS * 86400000) {
        errors.push({ field: 'endsAt', code: 'too_long_window', message: `Не довше ${MAX_WINDOW_DAYS} днів` });
    }

    return {
        errors,
        value: {
            title,
            body,
            audienceRoles: audienceRoles.sort((a, b) => ROLE_HIERARCHY.indexOf(b) - ROLE_HIERARCHY.indexOf(a)),
            pinned: input.pinned === true || input.pinned === 'true',
            startsAt,
            endsAt
        }
    };
}

function readerRoles(user) {
    return normalizeRoleList(user || {});
}

function mapAnnouncementRow(row, { now = new Date() } = {}) {
    if (!row) return null;
    const startsAt = row.starts_at ? new Date(row.starts_at) : null;
    const endsAt = row.ends_at ? new Date(row.ends_at) : null;
    let state = 'live';
    if (row.archived_at) state = 'archived';
    else if (startsAt && startsAt > now) state = 'scheduled';
    else if (endsAt && endsAt <= now) state = 'ended';
    const audienceRoles = Array.isArray(row.audience_roles) ? row.audience_roles : [];
    const authorName = row.author_name || row.author_username || '';
    return {
        id: Number(row.id),
        businessContext: row.business_context,
        title: row.title,
        body: row.body || '',
        audienceRoles,
        audienceAll: audienceRoles.length === 0,
        audienceLabels: audienceRoles.map(roleLabel),
        pinned: Boolean(row.pinned),
        startsAt: startsAt ? startsAt.toISOString() : null,
        endsAt: endsAt ? endsAt.toISOString() : null,
        createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
        createdBy: row.created_by == null ? null : Number(row.created_by),
        authorName,
        archivedAt: row.archived_at ? new Date(row.archived_at).toISOString() : null,
        state,
        personalRequested: Boolean(row.personal_requested_at),
        personalDelivered: Boolean(row.personal_delivered_at)
    };
}

const SELECT_COLUMNS = `
    ta.id, ta.business_context, ta.title, ta.body, ta.audience_roles, ta.pinned,
    ta.starts_at, ta.ends_at, ta.created_by, ta.created_at, ta.archived_at,
    ta.personal_requested_at, ta.personal_delivered_at,
    NULLIF(BTRIM(u.name), '') AS author_name, u.username AS author_username`;

/**
 * Posts the reader may see. Readers get live posts for any of their roles (primary + extra).
 * Publishers may ask for `manage: true`: every non-archived post of the business (scheduled and ended
 * included, any audience) so they can review and archive.
 */
async function listAnnouncements(db, { user, businessScope, manage = false, limit = LIST_LIMIT_MAX, now = new Date() } = {}) {
    const params = [];
    const conditions = ['ta.archived_at IS NULL', pushBusinessScopeCondition(params, businessScope, 'ta')];
    if (!manage) {
        params.push(now);
        conditions.push(`ta.starts_at <= $${params.length}`);
        conditions.push(`(ta.ends_at IS NULL OR ta.ends_at > $${params.length})`);
        params.push(readerRoles(user));
        conditions.push(`(cardinality(ta.audience_roles) = 0 OR ta.audience_roles && $${params.length}::text[])`);
    }
    const safeLimit = Math.max(1, Math.min(LIST_LIMIT_MAX, Number.parseInt(limit, 10) || LIST_LIMIT_MAX));
    params.push(safeLimit);
    const result = await db.query(`
        SELECT ${SELECT_COLUMNS}, COUNT(*) OVER() AS total_count
        FROM team_announcements ta
        LEFT JOIN users u ON u.id = ta.created_by
        WHERE ${conditions.join(' AND ')}
        ORDER BY ta.pinned DESC, ta.starts_at DESC, ta.id DESC
        LIMIT $${params.length}
    `, params);
    const rows = result.rows || [];
    const total = rows.length ? Number(rows[0].total_count) || rows.length : 0;
    const items = rows.map(row => mapAnnouncementRow(row, { now }));
    return { items, total, moreCount: Math.max(0, total - items.length) };
}

/** Publishes once per `input.requestKey`: the same attempt sent again returns the first announcement, `repeated: true`. */
async function createAnnouncement(db, { businessContext, input, actorId, now = new Date() }) {
    // The chat exists in the park only. A post nobody would ever get is refused, not silently kept.
    if (normalizeBusinessContext(businessContext) !== DEFAULT_BUSINESS_CONTEXT) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_NO_CHAT', 'У цій компанії ще немає чату, тому оголошення нікому надіслати', 409);
    }
    const context = normalizeBusinessContext(businessContext);
    const requestKey = input?.requestKey ?? null;
    if (requestKey !== null && !(typeof requestKey === 'string' && REQUEST_KEY.test(requestKey))) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_REQUEST_KEY_INVALID', 'Не вдалося надіслати. Онови сторінку й спробуй ще раз.', 400);
    }
    const { value, errors } = normalizeAnnouncementInput(input, { now });
    if (errors.length) throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_INVALID', 'Перевірте поля оголошення', 400, errors);
    const result = await db.query(`
        INSERT INTO team_announcements (business_context, title, body, audience_roles, pinned, starts_at, ends_at, created_by, personal_requested_at, request_key)
        VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8, NOW(), $9)
        ON CONFLICT (created_by, request_key) WHERE request_key IS NOT NULL DO NOTHING
        RETURNING id, business_context, title, body, audience_roles, pinned, starts_at, ends_at, created_by, created_at, archived_at, personal_requested_at, personal_delivered_at
    `, [context, value.title, value.body, value.audienceRoles, value.pinned,
        value.startsAt, value.endsAt, actorId || null, requestKey]);
    if (result.rows.length) return { announcement: mapAnnouncementRow(result.rows[0], { now }), repeated: false };
    const { rows } = await db.query('SELECT * FROM team_announcements WHERE created_by = $1 AND request_key = $2 AND business_context = $3', [actorId, requestKey, context]);
    if (!rows.length) throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_REQUEST_KEY_INVALID', 'Не вдалося надіслати. Онови сторінку й спробуй ще раз.', 409);
    return { announcement: mapAnnouncementRow(rows[0], { now }), repeated: true };
}

async function archiveAnnouncement(db, { id, businessScope, actorId, now = new Date() }) {
    const announcementId = Number.parseInt(id, 10);
    if (!Number.isInteger(announcementId) || announcementId <= 0) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_ID_INVALID', 'Невірний ідентифікатор оголошення', 400);
    }
    const params = [announcementId, actorId || null];
    const scopeSql = pushBusinessScopeCondition(params, businessScope, 'ta');
    const result = await db.query(`
        UPDATE team_announcements ta
        SET archived_at = now(), archived_by = $2
        WHERE ta.id = $1 AND ta.archived_at IS NULL AND ${scopeSql}
        RETURNING ta.id, ta.business_context, ta.title, ta.body, ta.audience_roles, ta.pinned,
                  ta.starts_at, ta.ends_at, ta.created_by, ta.created_at, ta.archived_at
    `, params);
    if (!result.rows.length) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_NOT_FOUND', 'Оголошення не знайдено або вже в архіві', 404);
    }
    return mapAnnouncementRow(result.rows[0], { now });
}

/** The announcement of one writable business, or a 404 for everybody else's. */
async function loadManagedAnnouncement(db, id, businessScope) {
    const announcementId = Number.parseInt(id, 10);
    if (!Number.isInteger(announcementId) || announcementId <= 0) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_ID_INVALID', 'Невірний ідентифікатор оголошення', 400);
    }
    const params = [announcementId];
    const scopeSql = pushBusinessScopeCondition(params, businessScope, 'ta');
    const { rows } = await db.query(`SELECT ta.* FROM team_announcements ta WHERE ta.id = $1 AND ta.archived_at IS NULL AND ${scopeSql}`, params);
    if (!rows.length) throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_NOT_FOUND', 'Оголошення не знайдено або вже в архіві', 404);
    return rows[0];
}

/** «Надіслати кожному»: an announcement from before personal delivery is sent when somebody asks for it, once. */
async function requestPersonalDelivery(db, { id, businessScope, now = new Date() }) {
    const row = await loadManagedAnnouncement(db, id, businessScope);
    if (row.ends_at && new Date(row.ends_at) <= now) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_ENDED', 'Оголошення вже завершилось', 409);
    }
    const saved = await db.query(
        'UPDATE team_announcements SET personal_requested_at = NOW() WHERE id = $1 AND personal_requested_at IS NULL AND archived_at IS NULL RETURNING id', [row.id]);
    if (!saved.rows.length) throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_ALREADY_SENT', 'Оголошення вже надіслано', 409);
    return Number(row.id);
}

/** «Нагадати»: one more message to those who have not pressed «Ознайомився», and to nobody else. */
async function remindAnnouncement(db, { id, businessScope, now = new Date() }) {
    const row = await loadManagedAnnouncement(db, id, businessScope);
    if (new Date(row.starts_at) > now || (row.ends_at && new Date(row.ends_at) <= now)) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_NOT_LIVE', 'Нагадати можна лише про чинне оголошення', 409);
    }
    const participants = await require('./parkWorkModuleAccess').loadParkWorkParticipants(db, 'chat');
    const reminded = await require('./chatCards/personal').remindUnacknowledged(db,
        { kind: 'announcement', subjectKey: row.id, gapMinutes: REMINDER_GAP_MINUTES, participants });
    if (!reminded) {
        throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_NOBODY_TO_REMIND',
            `Зараз нагадувати нікому: усі ознайомились або повідомлення було менш ніж ${REMINDER_GAP_MINUTES} хв тому`, 409);
    }
    return reminded;
}

/** Who has pressed «Ознайомився» and who has not. For publishers; people who have left are not counted. */
async function withPersonalProgress(db, items) {
    if (!items.length) return items;
    const { rows } = await db.query(
        `SELECT card.subject_key, card.user_id, card.acknowledged_at, card.delivered_at, card.reminded_at,
                COALESCE(NULLIF(BTRIM(u.name), ''), u.username) AS name
           FROM chat_personal_cards card JOIN users u ON u.id = card.user_id
          WHERE card.kind = 'announcement' AND card.subject_key = ANY($1::text[]) ORDER BY name, card.user_id`, [items.map(item => String(item.id))]);
    const working = rows.length ? await require('./parkWorkModuleAccess').loadParkWorkParticipantIds(db, 'chat') : new Set();
    return items.map(item => {
        const people = rows.filter(row => Number(row.subject_key) === item.id && working.has(Number(row.user_id)));
        const waiting = people.filter(row => !row.acknowledged_at);
        const last = Math.max(0, ...waiting.map(row => new Date(row.reminded_at || row.delivered_at || Date.now()).getTime()));
        return {
            ...item,
            personal: {
                requested: item.personalRequested, delivered: item.personalDelivered, total: people.length, acknowledged: people.length - waiting.length,
                waiting: waiting.map(row => row.name),
                remindAt: waiting.length ? new Date(last + REMINDER_GAP_MINUTES * 60_000).toISOString() : null
            }
        };
    });
}

module.exports = {
    BODY_MAX,
    LIST_LIMIT_MAX,
    PUBLISH_ACTION,
    TITLE_MAX,
    TeamAnnouncementError,
    archiveAnnouncement,
    audienceOptions,
    createAnnouncement,
    listAnnouncements,
    mapAnnouncementRow,
    normalizeAnnouncementInput,
    readerRoles,
    remindAnnouncement,
    requestPersonalDelivery,
    withPersonalProgress
};
