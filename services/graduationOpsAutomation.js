const { pool } = require('../db');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { sendsStandardNotices } = require('./outgoingCompany');
const { businessRecipientSql } = require('./businessUserAccess');
const { createLogger } = require('../utils/logger');
const { emitTaskCreatedNotificationOutboxEvent } = require('./notificationOutbox');
const { isTerminalOrArchived, taskActiveWorkSql, taskOutcomeOwnerChangeSql } = require('./taskAutomationPolicy');
const { pickShiftTaskOwner, shiftOwnerFields, workdayMoments } = require('./shiftTaskOwner');

const { isTelegramWorkOn } = require('./telegramWork');
const log = createLogger('GraduationOpsAutomation');

const SOURCE_ROSTER_MISSING = 'grad_roster_missing';
const SOURCE_PRINT_REMINDER = 'grad_print_reminder';
const SOURCE_CAPSULE_PREP = 'grad_capsule_prep';

const AUTOMATION_ROSTER = 'diploma_roster';
const AUTOMATION_PRINT = 'diploma_print_reminder';
const AUTOMATION_CAPSULE = 'capsule_prep';

const ACTIVE_TASK_SQL = "COALESCE(status, 'todo') NOT IN ('done','archived','cancelled')";
// Tasks begin when the customer agreed, not while a quote is still being put together.
const AGREED_STATUSES = new Set(['approved', 'booked']);
const LEADERSHIP_ROLES = ['creator', 'director', 'vice_director', 'senior_manager'];

function graduationAutomationBusinessContext(value) {
    const raw = value ?? DEFAULT_BUSINESS_CONTEXT;
    const text = String(raw || '').trim();
    return text || DEFAULT_BUSINESS_CONTEXT;
}

function safeArray(value) {
    if (Array.isArray(value)) return value;
    if (!value) return [];
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
}

function normalizeSelectedServices(value) {
    return safeArray(value)
        .map(item => {
            if (item && typeof item === 'object') {
                return {
                    ...item,
                    serviceId: item.serviceId ?? item.service_id ?? item.id ?? null,
                    name: item.name || item.serviceName || item.service_name || item.label || null,
                    sortOrder: item.sortOrder ?? item.sort_order ?? 0,
                    durationMin: item.durationMin ?? item.duration_min ?? item.duration ?? 0
                };
            }
            return { serviceId: item, name: null, sortOrder: 0, durationMin: 0 };
        })
        .filter(item => item.serviceId || item.name);
}

function serviceName(service = {}) {
    return String(service.name || service.serviceName || service.service_name || service.label || '').trim();
}

function hasDiplomaService(services = []) {
    return services.some(service => /диплом|diploma/i.test(serviceName(service)));
}

function hasCapsuleService(services = []) {
    return services.some(service => /капсул|capsule/i.test(serviceName(service)));
}

function isRosterReady(context = {}) {
    return Number(context.childrenCount || context.children_count || 0) > 0;
}

function addDays(dateText, days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText || ''))) return null;
    const d = new Date(`${dateText}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return null;
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function kyivOffsetMinutesAt(utcDate) {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Europe/Kyiv',
            timeZoneName: 'shortOffset'
        }).formatToParts(utcDate);
        const token = parts.find(part => part.type === 'timeZoneName')?.value || 'GMT+2';
        const match = token.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
        if (!match) return 120;
        const sign = match[1] === '-' ? -1 : 1;
        const hours = parseInt(match[2], 10) || 0;
        const minutes = parseInt(match[3] || '0', 10) || 0;
        return sign * (hours * 60 + minutes);
    } catch {
        return 120;
    }
}

function makeKyivTimestamp(dateText, timeText = '10:00') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText || ''))) return null;
    const time = /^\d{2}:\d{2}$/.test(String(timeText || '')) ? timeText : '10:00';
    const [year, month, day] = dateText.split('-').map(Number);
    const [hour, minute] = time.split(':').map(Number);
    const approxUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
    const offset = kyivOffsetMinutesAt(approxUtc);
    return new Date(Date.UTC(year, month - 1, day, hour, minute, 0) - offset * 60000).toISOString();
}

function computeReminderDate(eventDate) {
    return addDays(eventDate, -1);
}

function normalizeServiceTiming(value) {
    return safeArray(value).map(item => ({
        serviceId: item.serviceId ?? item.service_id ?? item.id ?? null,
        startTime: item.startTime || item.start_time || item.time || null,
        endTime: item.endTime || item.end_time || null,
        durationMin: item.durationMin ?? item.duration_min ?? item.duration ?? null
    }));
}

function timeTextToMinutes(value) {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
}

function graduationSegmentKey(name, id, index) {
    const base = String(name || id || `segment-${index + 1}`)
        .toLowerCase()
        .replace(/[^a-z0-9а-яіїєґ]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return base || `segment-${index + 1}`;
}

function graduationSegmentColorToken(item = {}) {
    const name = String(item.name || item.title || '').toLowerCase();
    const kind = String(item.operationKind || item.operation_kind || '').toLowerCase();
    if (/welcome|вхід|зустр|велкам|welcome-zone/i.test(name) || kind === 'welcome') return 'welcome';
    if (/диплом|diploma/i.test(name) || kind === 'diploma') return 'diploma';
    if (/анім|animation|анімац/i.test(name) || kind === 'animation') return 'animation';
    if (/капсул|capsule/i.test(name) || kind === 'capsule_time') return 'capsule';
    if (/фото|photo/i.test(name)) return 'photo';
    if (/майстер|мк|workshop|master/i.test(name)) return 'workshop';
    return 'service';
}

function buildGraduationTimelineItems(services = [], serviceTiming = []) {
    const timingById = new Map(normalizeServiceTiming(serviceTiming)
        .filter(item => item.serviceId)
        .map(item => [String(item.serviceId), item]));
    return normalizeSelectedServices(services)
        .map((service, index) => {
            const id = service.serviceId ?? service.id ?? null;
            const timing = id ? timingById.get(String(id)) : null;
            const name = serviceName(service);
            return {
                id,
                name,
                sortOrder: Number(service.sortOrder ?? service.sort_order ?? index + 1) || index + 1,
                durationMin: Number(timing?.durationMin ?? service.durationMin ?? service.duration_min ?? service.duration ?? 0) || 0,
                startTime: timing?.startTime || null,
                endTime: timing?.endTime || null,
                timelineVisible: service.timelineVisible ?? service.timeline_visible ?? true,
                operationKind: service.operationKind || service.operation_kind || (
                    /диплом|diploma/i.test(name) ? 'diploma' : (/капсул|capsule/i.test(name) ? 'capsule_time' : 'service')
                )
            };
        })
        .filter(item => item.timelineVisible !== false)
        .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
}

function buildGraduationSegments(services = [], serviceTiming = [], eventStartTime = null) {
    const baseMin = timeTextToMinutes(eventStartTime);
    let cursor = 0;
    return buildGraduationTimelineItems(services, serviceTiming)
        // An entry ticket has no length of its own: it must not take fifteen minutes of the programme.
        .filter(item => item.durationMin > 0 || (item.startTime && item.endTime))
        .map((item, index) => {
            const startMin = timeTextToMinutes(item.startTime);
            const endMin = timeTextToMinutes(item.endTime);
            let durationMin = Number(item.durationMin || 0) || 0;
            if (!durationMin && startMin !== null && endMin !== null) {
                durationMin = Math.max(0, endMin >= startMin ? endMin - startMin : (24 * 60 - startMin + endMin));
            }
            if (!durationMin) durationMin = 15;

            let startOffsetMin = cursor;
            if (baseMin !== null && startMin !== null) {
                const rawOffset = startMin >= baseMin ? startMin - baseMin : (24 * 60 - baseMin + startMin);
                startOffsetMin = Math.max(0, rawOffset);
            }
            cursor = Math.max(cursor, startOffsetMin + durationMin);

            const key = graduationSegmentKey(item.name, item.id, index);
            return {
                id: `seg_${item.id || index + 1}_${key}`.slice(0, 80),
                source: item.id ? 'package' : 'manual',
                key,
                serviceId: item.id || null,
                title: item.name || 'Складова випускного',
                startOffsetMin,
                durationMin,
                colorToken: graduationSegmentColorToken(item),
                lockedToPackage: false,
                notes: '',
                sortOrder: Number(item.sortOrder || index + 1) || index + 1,
                operationKind: item.operationKind || 'service',
                timelineVisible: item.timelineVisible !== false
            };
        })
        .filter(segment => segment.timelineVisible !== false)
        .sort((a, b) => Number(a.startOffsetMin || 0) - Number(b.startOffsetMin || 0));
}

async function buildGraduationSegmentsForQuote(query, quoteRow, serviceTimingOverride = null, eventStartTime = null) {
    const businessContext = graduationAutomationBusinessContext(quoteRow.business_context || quoteRow.businessContext);
    const services = await hydrateSelectedServices(query, quoteRow.selected_services || [], quoteRow.package_id || null, businessContext);
    const timing = serviceTimingOverride || quoteRow.service_timing || [];
    return buildGraduationSegments(services, timing, eventStartTime || quoteRow.event_start_time || null);
}

async function hydrateSelectedServices(query, selectedServices, packageId = null, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const scopedContext = graduationAutomationBusinessContext(businessContext);
    const normalized = normalizeSelectedServices(selectedServices);
    let ids = normalized.map(item => parseInt(item.serviceId, 10)).filter(Number.isInteger);
    if (!ids.length && packageId) {
        const packageRows = await query.query(
            `SELECT s.*
             FROM graduation_package_items pi
             JOIN graduation_services s
               ON s.id = pi.service_id
              AND COALESCE(s.business_context, 'event_genix') = $2
             WHERE pi.package_id = $1
               AND COALESCE(pi.business_context, 'event_genix') = $2
             ORDER BY s.sort_order`,
            [packageId, scopedContext]
        );
        return packageRows.rows.map(row => ({
            serviceId: row.id,
            name: row.name,
            sortOrder: row.sort_order,
            durationMin: row.duration_min,
            category: row.category,
            timelineVisible: row.timeline_visible !== false,
            operationKind: row.operation_kind || null
        }));
    }

    if (!ids.length) return normalized;
    ids = [...new Set(ids)];
    const details = await query.query(
        `SELECT id, name, sort_order, duration_min, category, timeline_visible, operation_kind
         FROM graduation_services
         WHERE id = ANY($1::int[])
           AND COALESCE(business_context, 'event_genix') = $2`,
        [ids, scopedContext]
    );
    const detailById = new Map(details.rows.map(row => [String(row.id), row]));
    return normalized.map(item => {
        const row = detailById.get(String(item.serviceId));
        if (!row) return item;
        return {
            ...item,
            serviceId: row.id,
            name: row.name,
            sortOrder: row.sort_order,
            // Quotes of a buyer's separate copy keep the length of that day; the quotes of the first business never have it.
            durationMin: item.savedMinutes ?? row.duration_min,
            category: row.category,
            timelineVisible: row.timeline_visible !== false,
            operationKind: row.operation_kind || null
        };
    });
}

async function buildGraduationTimelineItemsForQuote(query, quoteRow, serviceTimingOverride = null) {
    const businessContext = graduationAutomationBusinessContext(quoteRow.business_context || quoteRow.businessContext);
    const services = await hydrateSelectedServices(query, quoteRow.selected_services || [], quoteRow.package_id || null, businessContext);
    const timing = serviceTimingOverride || quoteRow.service_timing || [];
    return buildGraduationTimelineItems(services, timing);
}

async function loadQuoteContext(query, quoteId, businessContext = null) {
    const scopedContext = businessContext ? graduationAutomationBusinessContext(businessContext) : null;
    const params = [quoteId];
    const businessContextSql = scopedContext
        ? ` AND COALESCE(q.business_context, 'event_genix') = $${params.push(scopedContext)}`
        : '';
    const quoteResult = await query.query(
        `SELECT q.*, q.event_date::text AS event_date_text, p.name AS child_pack_name, p.diploma_context_text, p.wording_mode,
                b.date AS booking_date, b.time AS booking_time, b.created_by AS booking_created_by,
                COALESCE(b.status, 'confirmed') <> 'cancelled' AND b.id IS NOT NULL AS booking_alive,
                COUNT(c.id)::int AS children_count
         FROM graduation_quotes q
         LEFT JOIN graduation_child_packs p
           ON p.id = q.child_pack_id
          AND COALESCE(p.business_context, 'event_genix') = COALESCE(q.business_context, 'event_genix')
         LEFT JOIN bookings b
           ON b.id = q.booking_id
          AND COALESCE(b.business_context, 'event_genix') = COALESCE(q.business_context, 'event_genix')
         LEFT JOIN graduation_children c
           ON COALESCE(c.business_context, 'event_genix') = COALESCE(q.business_context, 'event_genix')
          AND (c.graduation_quote_id = q.id OR (q.child_pack_id IS NOT NULL AND c.child_pack_id = q.child_pack_id))
         WHERE q.id = $1${businessContextSql}
         GROUP BY q.id, p.id, b.id`,
        params
    );
    const quote = quoteResult.rows[0];
    if (!quote) return null;
    const quoteBusinessContext = graduationAutomationBusinessContext(quote.business_context || scopedContext);
    const services = await hydrateSelectedServices(query, quote.selected_services || [], quote.package_id || null, quoteBusinessContext);
    // The date of a cancelled event says nothing about the next one.
    const booking = quote.booking_alive === false ? {} : quote;
    return {
        quote,
        status: String(quote.status || 'draft').toLowerCase(),
        bookingLost: Boolean(quote.booking_id) && quote.booking_alive === false,
        businessContext: quoteBusinessContext,
        services,
        childrenCount: Number(quote.children_count || 0),
        eventDate: booking.booking_date || quote.event_date_text || null,
        eventTime: booking.booking_time || quote.event_start_time || null,
        bookingId: quote.booking_id || null,
        managerUsername: quote.created_by || quote.booking_created_by || null
    };
}

async function resolveUserByUsername(query, username) {
    const raw = String(username || '').trim();
    if (!raw) return null;
    const result = await query.query(
        `SELECT id, username, name, role
         FROM users
         WHERE COALESCE(is_active, true) = true
           AND (username = $1 OR name = $1)
         ORDER BY id
         LIMIT 1`,
        [raw]
    );
    return result.rows[0] || null;
}

// AC-30: role-picked owners and observers come from the quote's business,
// using their role in that business.
async function resolveFirstUserByRoles(query, roles, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const params = [roles];
    const access = businessRecipientSql(businessContext, params, 'users');
    const result = await query.query(
        `SELECT id, username, name, role
         FROM (SELECT id, username, name, ${access.roleSql} AS role
               FROM users
               WHERE COALESCE(is_active, true) = true ${access.condition}) users
         WHERE role = ANY($1::text[])
         ORDER BY CASE role
            WHEN 'creator' THEN 0
            WHEN 'director' THEN 1
            WHEN 'vice_director' THEN 2
            WHEN 'senior_manager' THEN 3
            WHEN 'art_director' THEN 4
            ELSE 9 END,
            id
         LIMIT 1`,
        params
    );
    return result.rows[0] || null;
}

async function leadershipObserverIds(query, ownerUserId = null, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const params = [LEADERSHIP_ROLES, ownerUserId || null];
    const access = businessRecipientSql(businessContext, params, 'u');
    const result = await query.query(
        `SELECT DISTINCT u.id
         FROM users u
         WHERE COALESCE(u.is_active, true) = true
           AND ${access.roleSql} = ANY($1::text[])
           AND ($2::int IS NULL OR u.id <> $2::int)
           ${access.condition}
         ORDER BY u.id`,
        params
    );
    return result.rows.map(row => row.id).filter(Boolean);
}

async function ensureTaskObservers(query, taskId, observerIds = [], actorUserId = null) {
    const uniqueIds = [...new Set(observerIds.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0))];
    for (const userId of uniqueIds) {
        await query.query(
            `INSERT INTO task_observers (task_id, user_id, access_level, added_by)
             VALUES ($1, $2, 'watch', $3)
             ON CONFLICT (task_id, user_id) DO UPDATE
             SET access_level = CASE
                    WHEN task_observers.access_level = 'full' THEN 'full'
                    WHEN task_observers.access_level = 'materials' THEN 'materials'
                    ELSE EXCLUDED.access_level
                 END,
                 added_by = COALESCE(task_observers.added_by, EXCLUDED.added_by)`,
            [taskId, userId, actorUserId || null]
        );
    }
}

async function findAutomationTask(query, sourceType, quoteId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const scopedContext = graduationAutomationBusinessContext(businessContext);
    const result = await query.query(
        `SELECT *, xmin::text AS row_revision
         FROM tasks
         WHERE source_type = $1 AND source_id = $2
           AND COALESCE(business_context, 'event_genix') = $3
         ORDER BY CASE WHEN ${ACTIVE_TASK_SQL} THEN 0 ELSE 1 END, id DESC
         LIMIT 1`,
        [sourceType, String(quoteId), scopedContext]
    );
    return result.rows[0] || null;
}

async function upsertAutomationState(query, quoteId, key, patch = {}) {
    const payload = patch.payload || {};
    const current = table => ['business_context', 'booking_id', 'state', 'task_id', 'scheduled_for', 'artifact_url', 'not_ready_reason', 'payload']
        .map(column => `${table}.${column}`).join(', ');
    const businessContext = graduationAutomationBusinessContext(patch.businessContext || patch.business_context);
    const result = await query.query(
        `INSERT INTO graduation_automation_state (
            graduation_quote_id, business_context, booking_id, automation_key, state, task_id, scheduled_for,
            artifact_url, not_ready_reason, payload, last_notified_at
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
         ON CONFLICT (graduation_quote_id, automation_key) DO UPDATE
         SET business_context = EXCLUDED.business_context,
             booking_id = EXCLUDED.booking_id,
             state = EXCLUDED.state,
             task_id = EXCLUDED.task_id,
             scheduled_for = EXCLUDED.scheduled_for,
             artifact_url = EXCLUDED.artifact_url,
             not_ready_reason = EXCLUDED.not_ready_reason,
             payload = EXCLUDED.payload,
             last_notified_at = CASE
                WHEN EXCLUDED.last_notified_at IS NOT NULL THEN EXCLUDED.last_notified_at
                WHEN graduation_automation_state.scheduled_for IS DISTINCT FROM EXCLUDED.scheduled_for
                  OR graduation_automation_state.state = 'cancelled'
                THEN EXCLUDED.last_notified_at
                ELSE graduation_automation_state.last_notified_at
             END,
             updated_at = NOW()
         WHERE EXCLUDED.last_notified_at IS NOT NULL
            OR (${current('graduation_automation_state')}) IS DISTINCT FROM (${current('EXCLUDED')})
         RETURNING *`,
        [
            quoteId,
            businessContext,
            patch.bookingId || null,
            key,
            patch.state || 'active',
            patch.taskId || null,
            patch.scheduledFor || null,
            patch.artifactUrl || null,
            patch.notReadyReason || null,
            JSON.stringify(payload),
            patch.lastNotifiedAt || null
        ]
    );
    return result.rows[0] || null;
}

async function isActiveUser(query, userId) {
    const { rows } = await query.query('SELECT 1 FROM users WHERE id = $1 AND COALESCE(is_active, true) = true', [userId]);
    return rows.length > 0;
}

/** When nobody is named: keep the person the task already has, otherwise the manager or admin on shift. */
async function fallbackTaskOwner(query, existing, businessContext) {
    if (existing?.owner_user_id && await isActiveUser(query, existing.owner_user_id)) return existing;
    const now = Date.now();
    const { owner } = await pickShiftTaskOwner(query, {
        businessContext, professions: ['manager', 'admin'], at: workdayMoments(null, now), now
    });
    return owner ? shiftOwnerFields(owner) : existing;
}

/**
 * A person closed this task, so the automation must not reopen it.
 * Closing by the automation itself leaves its own mark in control_meta and stays reversible.
 */
function closedByPerson(task) {
    const closedByAutomation = task.control_meta?.resolvedReason || task.control_meta?.cancelReason;
    return isTerminalOrArchived(task) && !closedByAutomation;
}

/** What the check itself last put on the task. A different value on the task means a person changed it. */
function automaticAssignment(task) {
    return task?.control_meta?.automaticAssignment || null;
}

/** A person chosen by hand wins over everybody the check would choose, for as long as that account is active. */
async function hasManualOwner(query, existing) {
    const automatic = automaticAssignment(existing);
    return Boolean(automatic && existing.owner_user_id) && existing.owner_user_id !== automatic.ownerUserId
        && isActiveUser(query, existing.owner_user_id);
}

/** A deadline moved by hand stays until the graduation itself moves to another day. */
async function hasManualDeadline(query, existing, eventDate) {
    const automatic = automaticAssignment(existing);
    if (!automatic || automatic.eventDate !== eventDate) return false;
    const { rows } = await query.query(
        `SELECT 1 FROM tasks WHERE id = $1
           AND (date IS DISTINCT FROM $2 OR deadline IS DISTINCT FROM $3::timestamp)`,
        [existing.id, automatic.date, automatic.deadline]
    );
    return rows.length > 0;
}

// Columns the check keeps in step with the graduation, in the order of the query parameters.
const SYNCED_TASK_COLUMNS = Object.freeze([
    ['title', 1], ['description', 2], ['date', 3], ['priority', 4], ['assigned_to', 5], ['owner', 6], ['owner_user_id', 7],
    ['deadline', 8], ['source_entity_type', 9], ['source_entity_id', 10], ['owner_role', 11], ['task_kind', 12],
    ['remind_at', 14], ['next_notification_at', 15], ['related_entity_type', 16], ['related_entity_id', 17],
    ['source_module', 18], ['control_mode', 19], ['critical_reason', 20], ['control_meta', 21], ['pack_status', 22],
    ['business_context', 23]
]);
const DEADLINE_COLUMNS = new Set(['date', 'deadline', 'remind_at', 'next_notification_at']);
// $25 is true when a person moved the deadline.
const syncedTaskValue = ([column, param]) => (DEADLINE_COLUMNS.has(column)
    ? `CASE WHEN $25::boolean THEN ${column} ELSE $${param} END` : `$${param}`);

async function upsertControlledTask(query, sourceType, quoteId, data = {}) {
    const businessContext = graduationAutomationBusinessContext(data.businessContext || data.business_context);
    const existing = await findAutomationTask(query, sourceType, quoteId, businessContext);
    if (existing && closedByPerson(existing)) return existing;
    const manualOwner = await hasManualOwner(query, existing);
    const manualDeadline = await hasManualDeadline(query, existing, data.eventDate || null);
    let named = existing;
    if (!manualOwner) {
        named = data.owner?.id
            ? { owner_user_id: data.owner.id, assigned_to: data.owner.name || data.owner.username }
            : await fallbackTaskOwner(query, existing, businessContext);
    }
    const ownerUserId = named?.owner_user_id || null;
    // Without a person the task still says who is expected to take it.
    const assignedTo = (ownerUserId && named.assigned_to) || data.ownerLabel || null;
    const previous = automaticAssignment(existing);
    const controlMeta = {
        ...(data.controlMeta || {}),
        automaticAssignment: {
            ownerUserId: manualOwner ? previous.ownerUserId : ownerUserId,
            eventDate: data.eventDate || null,
            date: manualDeadline ? previous.date : data.date || null,
            deadline: manualDeadline ? previous.deadline : data.deadline || null
        },
        automationSource: sourceType,
        businessContext,
        graduationQuoteId: quoteId,
        bookingId: data.bookingId || null,
        lifecycle: data.lifecycle || 'active'
    };
    const params = [
        data.title,
        data.description || null,
        data.date || null,
        data.priority || 'normal',
        assignedTo,
        assignedTo,
        ownerUserId,
        data.deadline || null,
        data.sourceEntityType || null,
        data.sourceEntityId || null,
        data.ownerRole || null,
        data.taskKind || 'action',
        data.workflowState || 'todo',
        data.remindAt || null,
        data.nextNotificationAt || null,
        data.relatedEntityType || 'graduation_quote',
        String(quoteId),
        data.sourceModule || 'graduation',
        data.controlMode || 'normal',
        data.criticalReason || null,
        JSON.stringify(controlMeta),
        data.packStatus || null
    ];

    if (existing) {
        const result = await query.query(
            `UPDATE tasks
             SET ${SYNCED_TASK_COLUMNS.map(entry => `${entry[0]} = ${syncedTaskValue(entry)}`).join(', ')},
                 ${taskOutcomeOwnerChangeSql('$7')},
                 workflow_state = CASE WHEN status IN ('done','archived','cancelled') THEN $13 ELSE COALESCE(NULLIF(workflow_state, 'done'), $13) END,
                 status = CASE WHEN status IN ('done','archived','cancelled') THEN 'todo' ELSE status END,
                 completed_at = CASE WHEN status IN ('done','archived','cancelled') THEN NULL ELSE completed_at END,
                 visibility = 'team',
                 task_mode = 'work',
                 task_type = 'human',
                 updated_at = NOW(),
                 archived_at = NULL,
                 archive_reason = NULL
             WHERE id = $24
               -- Somebody changed the task after it was read: their change stays, the next check sees it.
               AND xmin::text = $26
               AND (NOT ${taskActiveWorkSql('tasks')}
                    OR COALESCE(workflow_state, 'done') = 'done'
                    OR (visibility, task_mode, task_type) IS DISTINCT FROM ('team', 'work', 'human')
                    OR ${SYNCED_TASK_COLUMNS.map(entry => `${entry[0]} IS DISTINCT FROM ${syncedTaskValue(entry)}`).join(' OR ')})
             RETURNING *`,
            [...params, businessContext, existing.id, manualDeadline, existing.row_revision]
        );
        return result.rows[0] || existing;
    }

    const result = await query.query(
        `INSERT INTO tasks (
            title, description, date, priority, assigned_to, owner, owner_user_id, created_by,
            task_type, deadline, dependency_ids, control_policy, source_type, source_id,
            category, source_entity_type, source_entity_id, owner_role, type, task_mode,
             task_kind, visibility, workflow_state, remind_at, next_notification_at,
             related_entity_type, related_entity_id, source_module, control_mode, critical_reason,
             control_meta, pack_status, business_context
          )
         VALUES ($1,$2,$3,$4,$5,$6,$7,'graduation-ops',
            'human',$8,'{}',$9::jsonb,$10,$11,
            $12,$13,$14,$15,'auto','work',
            $16,'team',$17,$18,$19,
            $20,$21,$22,$23,$24,
            $25::jsonb,$26,$27)
         RETURNING *`,
        [
            data.title,
            data.description || null,
            data.date || null,
            data.priority || 'normal',
            assignedTo,
            assignedTo,
            ownerUserId,
            data.deadline || null,
            JSON.stringify(data.controlPolicy || { reminder_minutes: [1440, 240, 60], escalation_after_minutes: 240 }),
            sourceType,
            String(quoteId),
            data.category || 'event',
            data.sourceEntityType || null,
            data.sourceEntityId || null,
            data.ownerRole || null,
            data.taskKind || 'action',
            data.workflowState || 'todo',
            data.remindAt || null,
            data.nextNotificationAt || null,
            data.relatedEntityType || 'graduation_quote',
            String(quoteId),
            data.sourceModule || 'graduation',
            data.controlMode || 'normal',
            data.criticalReason || null,
            JSON.stringify(controlMeta),
            data.packStatus || null,
            businessContext
        ]
    );
    const task = result.rows[0];
    await emitTaskCreatedNotificationOutboxEvent(task, {
        pool: query,
        hermesOutboxEnabled: data.hermesOutboxEnabled,
        skipHermesOutbox: data.skipHermesOutbox,
        hermesOutboxContext: data.hermesOutboxContext,
        env: data.env
    });
    return task;
}

async function completeAutomationTask(query, sourceType, quoteId, reason, packStatus = 'ready', businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const scopedContext = graduationAutomationBusinessContext(businessContext);
    const existing = await findAutomationTask(query, sourceType, quoteId, scopedContext);
    if (!existing) return null;
    const result = await query.query(
        `UPDATE tasks
         SET status = 'done',
             workflow_state = 'done',
             completed_at = COALESCE(completed_at, NOW()),
             pack_status = COALESCE($3, pack_status),
             control_meta = COALESCE(control_meta, '{}'::jsonb) || jsonb_build_object('resolvedReason', $4::text, 'resolvedAt', NOW()),
             updated_at = NOW()
         WHERE source_type = $1
           AND source_id = $2
           AND COALESCE(business_context, 'event_genix') = $5
           AND ${ACTIVE_TASK_SQL}
         RETURNING *`,
        [sourceType, String(quoteId), packStatus || null, reason || 'resolved', scopedContext]
    );
    return result.rows[0] || existing;
}

async function cancelAutomationTask(query, sourceType, quoteId, reason, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const scopedContext = graduationAutomationBusinessContext(businessContext);
    const result = await query.query(
        `UPDATE tasks
         SET status = 'done',
             workflow_state = 'archived',
             completed_at = COALESCE(completed_at, NOW()),
             archived_at = COALESCE(archived_at, NOW()),
             archive_reason = $3::text,
             control_meta = COALESCE(control_meta, '{}'::jsonb) || jsonb_build_object('cancelReason', $3::text, 'cancelledAt', NOW()),
             updated_at = NOW()
         WHERE source_type = $1
           AND source_id = $2
           AND COALESCE(business_context, 'event_genix') = $4
           AND ${ACTIVE_TASK_SQL}
         RETURNING *`,
        [sourceType, String(quoteId), reason || 'automation no longer applies', scopedContext]
    );
    return result.rows[0] || findAutomationTask(query, sourceType, quoteId, scopedContext);
}

function quoteLabel(context) {
    return context.quote.quote_number || `#${context.quote.id}`;
}

function eventLabel(context) {
    const date = context.eventDate || 'дату ще не вказано';
    const time = context.eventTime || 'час ще не вказано';
    return `${date} ${time}`;
}

function sourceEntity(context) {
    return context.bookingId
        ? { sourceEntityType: 'booking', sourceEntityId: context.bookingId }
        : { sourceEntityType: null, sourceEntityId: null };
}

function graduationQuotePdfUrl(context) {
    const businessContext = graduationAutomationBusinessContext(context.businessContext || context.quote?.business_context);
    return `/api/graduation/quotes/${context.quote.id}/diplomas/export/pdf?businessContext=${encodeURIComponent(businessContext)}`;
}

async function ensureMissingRosterTask(query, context, actor = {}, outboxOptions = {}) {
    const manager = await resolveUserByUsername(query, context.managerUsername);
    const source = sourceEntity(context);
    const artifactUrl = graduationQuotePdfUrl(context);
    const task = await upsertControlledTask(query, SOURCE_ROSTER_MISSING, context.quote.id, {
        title: `Внести список дітей для дипломів ${quoteLabel(context)}`,
        description: [
            `У випускному ${quoteLabel(context)} є дипломи, але список дітей ще не заповнений.`,
            `Подія: ${eventLabel(context)}.`,
            'Потрібно внести або привʼязати список дітей, щоб PDF дипломів був готовий до друку.'
        ].join('\n'),
        date: context.eventDate || null,
        deadline: context.eventDate ? makeKyivTimestamp(context.eventDate, context.eventTime || '10:00') : null,
        priority: 'high',
        owner: manager,
        eventDate: context.eventDate,
        ownerLabel: context.managerUsername || 'Менеджер',
        ownerRole: 'manager',
        taskKind: 'checklist',
        workflowState: 'todo',
        category: 'event',
        controlMode: 'special_control',
        criticalReason: 'graduation_diploma_roster_missing',
        packStatus: 'draft',
        controlMeta: {
            reason: 'graduation_diploma_roster_missing',
            rosterReady: false,
            childrenCount: context.childrenCount,
            printArtifactUrl: artifactUrl
        },
        businessContext: context.businessContext,
        ...source,
        ...outboxOptions
    });
    const observers = await leadershipObserverIds(query, task.owner_user_id || null, context.businessContext);
    await ensureTaskObservers(query, task.id, observers, actor?.id || actor?.userId || null);
    await upsertAutomationState(query, context.quote.id, AUTOMATION_ROSTER, {
        bookingId: context.bookingId,
        state: 'active',
        taskId: task.id,
        notReadyReason: 'missing_roster',
        businessContext: context.businessContext,
        payload: { childrenCount: context.childrenCount, specialControl: true }
    });
    return task;
}

async function ensurePrintReminderTask(query, context, rosterReady, actor = {}, outboxOptions = {}) {
    const artDirector = await resolveFirstUserByRoles(query, ['art_director'], context.businessContext);
    const reminderDate = computeReminderDate(context.eventDate);
    const reminderAt = reminderDate ? makeKyivTimestamp(reminderDate, '10:00') : null;
    const artifactUrl = graduationQuotePdfUrl(context);
    const readinessLine = rosterReady
        ? `PDF для друку: ${artifactUrl}`
        : 'PDF ще не готовий: бракує заповненого списку дітей.';
    const source = sourceEntity(context);
    const task = await upsertControlledTask(query, SOURCE_PRINT_REMINDER, context.quote.id, {
        title: `Друк дипломів для випускного ${quoteLabel(context)}`,
        description: [
            `За день до випускного потрібно перевірити та роздрукувати дипломи.`,
            `Подія: ${eventLabel(context)}.`,
            readinessLine
        ].join('\n'),
        date: reminderDate || context.eventDate || null,
        deadline: reminderAt,
        remindAt: reminderAt,
        nextNotificationAt: reminderAt,
        priority: rosterReady ? 'normal' : 'high',
        owner: artDirector,
        eventDate: context.eventDate,
        ownerLabel: 'Арт-директор',
        ownerRole: 'art_director',
        taskKind: 'reminder',
        workflowState: reminderDate ? 'scheduled' : 'todo',
        category: 'event',
        controlMode: rosterReady ? 'normal' : 'special_control',
        criticalReason: rosterReady ? null : 'graduation_diploma_print_not_ready',
        packStatus: rosterReady ? 'ready' : 'draft',
        controlMeta: {
            reason: 'graduation_diploma_print_reminder',
            rosterReady,
            childrenCount: context.childrenCount,
            artifactUrl,
            reminderDate
        },
        businessContext: context.businessContext,
        ...source,
        ...outboxOptions
    });
    if (!rosterReady) {
        const observers = await leadershipObserverIds(query, task.owner_user_id || null, context.businessContext);
        await ensureTaskObservers(query, task.id, observers, actor?.id || actor?.userId || null);
    }
    await upsertAutomationState(query, context.quote.id, AUTOMATION_PRINT, {
        bookingId: context.bookingId,
        state: reminderAt ? 'scheduled' : 'blocked',
        taskId: task.id,
        scheduledFor: reminderAt,
        artifactUrl: rosterReady ? artifactUrl : null,
        notReadyReason: rosterReady ? null : 'missing_roster',
        businessContext: context.businessContext,
        payload: { childrenCount: context.childrenCount, rosterReady, reminderDate }
    });
    return task;
}

async function ensureCapsulePrepTask(query, context, actor = {}, outboxOptions = {}) {
    const manager = await resolveUserByUsername(query, context.managerUsername);
    const source = sourceEntity(context);
    const deadlineDate = context.eventDate ? addDays(context.eventDate, -3) || context.eventDate : null;
    const deadlineAt = deadlineDate ? makeKyivTimestamp(deadlineDate, '12:00') : null;
    const task = await upsertControlledTask(query, SOURCE_CAPSULE_PREP, context.quote.id, {
        title: `Підготувати капсулу часу ${quoteLabel(context)}`,
        description: [
            `У випускному ${quoteLabel(context)} обрана "Капсула часу".`,
            `Подія: ${eventLabel(context)}.`,
            'Поточний fallback: внутрішня підготовка/замовлення реквізиту. Майбутній contractor-bot має підписатися на подію graduation_capsule_requested.'
        ].join('\n'),
        date: deadlineDate || context.eventDate || null,
        deadline: deadlineAt,
        priority: 'high',
        owner: manager,
        eventDate: context.eventDate,
        ownerLabel: context.managerUsername || 'Менеджер',
        ownerRole: 'manager',
        taskKind: 'action',
        workflowState: deadlineDate ? 'scheduled' : 'todo',
        category: 'purchase',
        controlMode: 'normal',
        packStatus: 'confirmed',
        controlMeta: {
            reason: 'graduation_capsule_requested',
            futureAdapterEvent: 'graduation_capsule_requested',
            vendorBotReady: false
        },
        businessContext: context.businessContext,
        ...source,
        ...outboxOptions
    });
    await upsertAutomationState(query, context.quote.id, AUTOMATION_CAPSULE, {
        bookingId: context.bookingId,
        state: 'active',
        taskId: task.id,
        scheduledFor: deadlineAt,
        businessContext: context.businessContext,
        payload: { futureAdapterEvent: 'graduation_capsule_requested', vendorBotReady: false }
    });
    return task;
}

/** Closes what is still open. Work that a person finished stays as it is. */
async function stopGraduationTasks(query, context, reason) {
    for (const [sourceType, key] of [[SOURCE_ROSTER_MISSING, AUTOMATION_ROSTER], [SOURCE_PRINT_REMINDER, AUTOMATION_PRINT],
        [SOURCE_CAPSULE_PREP, AUTOMATION_CAPSULE]]) {
        const closed = await cancelAutomationTask(query, sourceType, context.quote.id, reason, context.businessContext);
        await upsertAutomationState(query, context.quote.id, key, {
            bookingId: context.bookingId,
            state: 'cancelled',
            taskId: closed?.id || null,
            businessContext: context.businessContext,
            payload: { cancelled: true }
        });
    }
}

/** Why this graduation needs no tasks any more, or null. */
function graduationStopReason(context, options) {
    if (context.status === 'cancelled') return 'graduation quote cancelled';
    // A cancelled booking leaves its quote booked until somebody books it again.
    if (context.status === 'booked' && (options.bookingCancelled || context.bookingLost)) return 'graduation booking cancelled';
    if (options.reason === 'quote_status' && !AGREED_STATUSES.has(context.status)) return 'graduation quote not agreed';
    return null;
}

async function syncGraduationOpsForQuote(quoteId, options = {}) {
    const query = options.query || pool;
    const actor = options.actor || {};
    const requestedBusinessContext = options.businessContext || options.business_context || null;
    const outboxOptions = {
        hermesOutboxEnabled: options.hermesOutboxEnabled,
        skipHermesOutbox: options.skipHermesOutbox,
        hermesOutboxContext: options.hermesOutboxContext,
        env: options.env
    };
    const context = await loadQuoteContext(query, quoteId, requestedBusinessContext);
    if (!context) return { success: false, reason: 'quote_not_found', quoteId };
    const businessContext = context.businessContext;

    const stopReason = graduationStopReason(context, options);
    if (stopReason) {
        await stopGraduationTasks(query, context, stopReason);
        return { success: true, quoteId: context.quote.id, businessContext, readiness: { cancelled: true } };
    }
    // Before the agreement nothing new appears; a task that is already open stays correct.
    const wanted = async sourceType => {
        if (AGREED_STATUSES.has(context.status)) return true;
        const existing = await findAutomationTask(query, sourceType, context.quote.id, businessContext);
        return Boolean(existing) && !isTerminalOrArchived(existing);
    };

    const diplomaPresent = hasDiplomaService(context.services);
    const capsulePresent = hasCapsuleService(context.services);
    const rosterReady = isRosterReady(context);
    const tasks = {};

    if (diplomaPresent && !rosterReady) {
        if (await wanted(SOURCE_ROSTER_MISSING)) tasks.missingRoster = await ensureMissingRosterTask(query, context, actor, outboxOptions);
    } else {
        const closed = await completeAutomationTask(query, SOURCE_ROSTER_MISSING, context.quote.id, rosterReady ? 'roster_ready' : 'diploma_removed', rosterReady ? 'ready' : 'cancelled', businessContext);
        await upsertAutomationState(query, context.quote.id, AUTOMATION_ROSTER, {
            bookingId: context.bookingId,
            state: diplomaPresent ? 'satisfied' : 'cancelled',
            taskId: closed?.id || null,
            businessContext,
            payload: { childrenCount: context.childrenCount, rosterReady, diplomaPresent }
        });
    }

    if (diplomaPresent) {
        if (await wanted(SOURCE_PRINT_REMINDER)) tasks.printReminder = await ensurePrintReminderTask(query, context, rosterReady, actor, outboxOptions);
    } else {
        const cancelled = await cancelAutomationTask(query, SOURCE_PRINT_REMINDER, context.quote.id, 'diploma service removed', businessContext);
        await upsertAutomationState(query, context.quote.id, AUTOMATION_PRINT, {
            bookingId: context.bookingId,
            state: 'cancelled',
            taskId: cancelled?.id || null,
            businessContext,
            payload: { diplomaPresent: false }
        });
    }

    if (capsulePresent) {
        if (await wanted(SOURCE_CAPSULE_PREP)) tasks.capsulePrep = await ensureCapsulePrepTask(query, context, actor, outboxOptions);
    } else {
        const cancelled = await cancelAutomationTask(query, SOURCE_CAPSULE_PREP, context.quote.id, 'capsule service removed', businessContext);
        await upsertAutomationState(query, context.quote.id, AUTOMATION_CAPSULE, {
            bookingId: context.bookingId,
            state: 'cancelled',
            taskId: cancelled?.id || null,
            businessContext,
            payload: { capsulePresent: false }
        });
    }

    return {
        success: true,
        quoteId: context.quote.id,
        bookingId: context.bookingId,
        businessContext,
        readiness: {
            diplomaPresent,
            capsulePresent,
            rosterReady,
            childrenCount: context.childrenCount,
            eventDate: context.eventDate
        },
        tasks
    };
}

/** For the transaction that cancels or deletes a booking: its graduation needs no preparation from this moment. */
async function stopGraduationOfBooking(client, bookingId, businessContext) {
    const { rows } = await client.query(
        `SELECT id FROM graduation_quotes
         WHERE booking_id = $1 AND status = 'booked' AND COALESCE(business_context, 'event_genix') = $2`,
        [bookingId, graduationAutomationBusinessContext(businessContext)]
    );
    for (const { id } of rows) await syncGraduationOpsForQuote(id, { query: client, businessContext, bookingCancelled: true });
}

async function syncGraduationOpsForUpcoming(options = {}) {
    const query = options.query || pool;
    const limit = Math.max(1, Math.min(Number(options.limit || 200), 500));
    const requestedBusinessContext = options.businessContext || options.business_context || null;
    const scopedContext = requestedBusinessContext ? graduationAutomationBusinessContext(requestedBusinessContext) : null;
    const params = [];
    const businessContextSql = scopedContext
        ? ` AND COALESCE(q.business_context, 'event_genix') = $${params.push(scopedContext)}`
        : '';
    const limitParam = params.push(limit);
    const result = await query.query(
        `SELECT q.id, COALESCE(q.business_context, 'event_genix') AS business_context
         FROM graduation_quotes q
         LEFT JOIN bookings b
           ON b.id = q.booking_id
          AND COALESCE(b.business_context, 'event_genix') = COALESCE(q.business_context, 'event_genix')
         WHERE COALESCE(q.status, 'draft') NOT IN ('cancelled')
           ${businessContextSql}
           AND COALESCE(COALESCE(NULLIF(b.date, ''), q.event_date::text) >= (CURRENT_DATE - 2)::text, true)
         ORDER BY q.updated_at DESC, q.id DESC
         LIMIT $${limitParam}`,
        params
    );
    const synced = [];
    for (const row of result.rows) {
        try {
            synced.push(await syncGraduationOpsForQuote(row.id, {
                ...options,
                businessContext: row.business_context || scopedContext || DEFAULT_BUSINESS_CONTEXT
            }));
        } catch (err) {
            log.warn(`Graduation ops sync skipped for quote ${row.id}: ${err.message}`);
            synced.push({ success: false, quoteId: row.id, error: err.message });
        }
    }
    let reminders = null;
    if (options.dispatchDuePrintReminders) {
        reminders = await dispatchDuePrintReminders(options);
    }
    return { success: true, scanned: result.rows.length, synced, reminders };
}

async function dispatchDuePrintReminders(options = {}) {
    // Off: the reminder stays due instead of being stored as sent. The print task in CRM is created as before.
    if (!isTelegramWorkOn()) return { sent: 0, blocked: 0 };
    const query = options.query || pool;
    const todayResult = await query.query("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS today");
    const today = todayResult.rows[0]?.today;
    const requestedBusinessContext = options.businessContext || options.business_context || null;
    const scopedContext = requestedBusinessContext ? graduationAutomationBusinessContext(requestedBusinessContext) : null;
    const params = [AUTOMATION_PRINT, today];
    const businessContextSql = scopedContext
        ? ` AND COALESCE(s.business_context, 'event_genix') = $${params.push(scopedContext)}
           AND COALESCE(q.business_context, 'event_genix') = $${params.length}`
        : '';
    const due = await query.query(
        `SELECT s.*, q.quote_number, q.id AS quote_id, COALESCE(q.business_context, s.business_context, 'event_genix') AS quote_business_context
         FROM graduation_automation_state s
         JOIN graduation_quotes q
           ON q.id = s.graduation_quote_id
          AND COALESCE(q.business_context, 'event_genix') = COALESCE(s.business_context, 'event_genix')
         LEFT JOIN bookings b
           ON b.id = q.booking_id
          AND COALESCE(b.business_context, 'event_genix') = COALESCE(q.business_context, 'event_genix')
         LEFT JOIN tasks t ON t.id = s.task_id
         WHERE s.automation_key = $1
           AND (t.id IS NULL OR ${taskActiveWorkSql('t')})
           AND s.state IN ('scheduled','blocked')
           AND s.scheduled_for IS NOT NULL
           AND DATE(s.scheduled_for AT TIME ZONE 'Europe/Kyiv') <= $2::date
           AND COALESCE(COALESCE(NULLIF(b.date, ''), q.event_date::text) >= $2::date::text, true)
           AND s.last_notified_at IS NULL
           ${businessContextSql}
         ORDER BY s.scheduled_for ASC
         LIMIT 50`,
        params
    );
    if (!due.rows.length) return { sent: 0, blocked: 0 };

    let sent = 0;
    let blocked = 0;
    const { sendTelegramMessage, getConfiguredChatId } = require('./telegram');
    for (const row of due.rows) {
        const rowBusinessContext = graduationAutomationBusinessContext(row.quote_business_context || row.business_context || scopedContext);
        const context = await loadQuoteContext(query, row.graduation_quote_id, rowBusinessContext);
        if (!context) continue;
        const businessContext = context.businessContext;
        const rosterReady = isRosterReady(context);
        const artDirector = await resolveFirstUserByRoles(query, ['art_director'], businessContext);
        let chatId = null;
        if (artDirector?.id) {
            const tg = await query.query(
                `SELECT telegram_chat_id
                 FROM employee_profiles
                 WHERE user_id = $1 AND telegram_chat_id IS NOT NULL AND is_active = true
                 LIMIT 1`,
                [artDirector.id]
            );
            chatId = tg.rows[0]?.telegram_chat_id || null;
        }
        // The common group belongs to Park.
        if (!chatId && sendsStandardNotices(businessContext)) chatId = await getConfiguredChatId();
        if (!chatId) {
            await upsertAutomationState(query, context.quote.id, AUTOMATION_PRINT, {
                bookingId: context.bookingId,
                state: 'blocked',
                taskId: row.task_id || null,
                scheduledFor: row.scheduled_for,
                artifactUrl: row.artifact_url || null,
                notReadyReason: 'no_telegram_recipient',
                businessContext,
                payload: { ...row.payload, dispatchBlocked: 'no_telegram_recipient' }
            });
            blocked += 1;
            continue;
        }
        const artifactUrl = graduationQuotePdfUrl(context);
        const text = [
            `<b>Дипломи до друку: ${quoteLabel(context)}</b>`,
            `Подія: ${eventLabel(context)}`,
            rosterReady
                ? `PDF: ${artifactUrl}`
                : 'Блокер: список дітей ще не заповнений, PDF не готовий.'
        ].join('\n');
        const delivery = await sendTelegramMessage(chatId, text, { company: businessContext, standardNotice: true, silent: false });
        // The group of the company is not known now: the reminder stays due for the next run.
        if (delivery?.retryable) continue;
        await upsertAutomationState(query, context.quote.id, AUTOMATION_PRINT, {
            bookingId: context.bookingId,
            state: rosterReady ? 'sent' : 'blocked',
            taskId: row.task_id || null,
            scheduledFor: row.scheduled_for,
            artifactUrl: rosterReady ? artifactUrl : null,
            notReadyReason: rosterReady ? null : 'missing_roster',
            lastNotifiedAt: new Date().toISOString(),
            businessContext,
            payload: { ...row.payload, dispatchedTo: artDirector?.id ? 'art_director' : 'default_telegram', rosterReady }
        });
        sent += 1;
    }
    return { sent, blocked };
}

module.exports = {
    stopGraduationOfBooking,
    resolveFirstUserByRoles,
    AUTOMATION_CAPSULE,
    AUTOMATION_PRINT,
    AUTOMATION_ROSTER,
    SOURCE_CAPSULE_PREP,
    SOURCE_PRINT_REMINDER,
    SOURCE_ROSTER_MISSING,
    buildGraduationTimelineItems,
    buildGraduationSegments,
    buildGraduationSegmentsForQuote,
    buildGraduationTimelineItemsForQuote,
    computeReminderDate,
    dispatchDuePrintReminders,
    hasCapsuleService,
    hasDiplomaService,
    isRosterReady,
    makeKyivTimestamp,
    normalizeSelectedServices,
    syncGraduationOpsForQuote,
    syncGraduationOpsForUpcoming
};
