'use strict';

/**
 * services/teamAnnouncements.js — internal team announcements (dashboard П-5 = C, D-06).
 *
 * Owner and HR (registry action `team.announcements.publish`) post short notes for the team of one
 * business. A post is read by everyone in its audience roles (empty audience = everyone) while it is
 * live: not archived, started, not ended. The park speaker promo table `announcements` is a different
 * thing and is not read here.
 *
 * Extension point (open owner question Q-A): a read-only «У парку (гучномовець)» section may be added
 * to the dashboard payload once the audio pult chain is released. `loadExtensionSections()` is the
 * single place to add it; today it returns no sections.
 */

const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
const { normalizeRoleList } = require('./accountAccessPolicy');
const { pushBusinessScopeCondition, normalizeBusinessContext } = require('./businessContext');
const { professionLabel } = require('./dashboardPeople');

const PUBLISH_ACTION = 'team.announcements.publish';
const TITLE_MAX = 160;
const BODY_MAX = 4000;
const MAX_WINDOW_DAYS = 366;
const DASHBOARD_LIMIT = 5;
const LIST_LIMIT_MAX = 50;
const ANNOUNCEMENTS_HREF = '/dashboard#announcements';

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
        // Compatibility with the pre-П-5 widget renderer (title/content/priority/created_at/author_name).
        content: row.body || '',
        priority: row.pinned ? 'high' : 'normal',
        created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
        author_name: authorName
    };
}

const SELECT_COLUMNS = `
    ta.id, ta.business_context, ta.title, ta.body, ta.audience_roles, ta.pinned,
    ta.starts_at, ta.ends_at, ta.created_by, ta.created_at, ta.archived_at,
    NULLIF(BTRIM(u.name), '') AS author_name, u.username AS author_username`;

/**
 * Posts the reader may see. Readers get live posts for any of their roles (primary + extra).
 * Publishers may ask for `manage: true`: every non-archived post of the business (scheduled and ended
 * included, any audience) so they can review and archive.
 */
async function listAnnouncements(db, { user, businessScope, manage = false, limit = DASHBOARD_LIMIT, now = new Date() } = {}) {
    const params = [];
    const conditions = ['ta.archived_at IS NULL', pushBusinessScopeCondition(params, businessScope, 'ta')];
    if (!manage) {
        params.push(now);
        conditions.push(`ta.starts_at <= $${params.length}`);
        conditions.push(`(ta.ends_at IS NULL OR ta.ends_at > $${params.length})`);
        params.push(readerRoles(user));
        conditions.push(`(cardinality(ta.audience_roles) = 0 OR ta.audience_roles && $${params.length}::text[])`);
    }
    const safeLimit = Math.max(1, Math.min(LIST_LIMIT_MAX, Number.parseInt(limit, 10) || DASHBOARD_LIMIT));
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

async function createAnnouncement(db, { businessContext, input, actorId, now = new Date() }) {
    const { value, errors } = normalizeAnnouncementInput(input, { now });
    if (errors.length) throw new TeamAnnouncementError('TEAM_ANNOUNCEMENT_INVALID', 'Перевірте поля оголошення', 400, errors);
    const result = await db.query(`
        INSERT INTO team_announcements (business_context, title, body, audience_roles, pinned, starts_at, ends_at, created_by)
        VALUES ($1, $2, $3, $4::text[], $5, $6, $7, $8)
        RETURNING id, business_context, title, body, audience_roles, pinned, starts_at, ends_at, created_by, created_at, archived_at
    `, [normalizeBusinessContext(businessContext), value.title, value.body, value.audienceRoles, value.pinned,
        value.startsAt, value.endsAt, actorId || null]);
    return mapAnnouncementRow(result.rows[0], { now });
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

/**
 * Extension point for extra read-only sections (Q-A: park speaker «У парку»). Not built: the audio
 * pult chain is not released and the owner has not answered. Returns an empty list.
 */
async function loadExtensionSections() {
    return [];
}

/** Payload of the dashboard widget `announcements`. */
async function loadDashboardWidget(db, { user, businessScope, canPublish = false, now = new Date() } = {}) {
    const { items, total, moreCount } = await listAnnouncements(db, { user, businessScope, limit: DASHBOARD_LIMIT, now });
    const sections = await loadExtensionSections({ db, user, businessScope });
    return {
        announcements: items,
        total,
        moreCount,
        canPublish: Boolean(canPublish),
        href: ANNOUNCEMENTS_HREF,
        sections,
        meta: {
            source: 'team_announcements',
            limit: DASHBOARD_LIMIT,
            audience: 'roles_of_reader',
            parkSpeaker: 'not_built_q_a'
        }
    };
}

module.exports = {
    ANNOUNCEMENTS_HREF,
    BODY_MAX,
    DASHBOARD_LIMIT,
    LIST_LIMIT_MAX,
    PUBLISH_ACTION,
    TITLE_MAX,
    TeamAnnouncementError,
    archiveAnnouncement,
    audienceOptions,
    createAnnouncement,
    listAnnouncements,
    loadDashboardWidget,
    loadExtensionSections,
    mapAnnouncementRow,
    normalizeAnnouncementInput,
    readerRoles
};
