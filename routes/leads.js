/**
 * routes/leads.js — Leads (hot prospects) API
 * v20.7.0: Lead tracking, follow-up alerts
 * v20.9.13: Full CRUD with booking_id, instagram, source, lost_reason
 * v29.1.0: Sales funnel — lead types, pipeline stages, customer cards,
 *          mailing list, deposit auto-distribute, lost clients
 *
 * Endpoints:
 *   GET    /api/leads                    — list leads (with filters)
 *   GET    /api/leads/hot                — leads needing attention
 *   GET    /api/leads/stats              — funnel stats by status + type
 *   GET    /api/leads/pipeline           — pipeline funnel by stages
 *   POST   /api/leads                    — create lead
 *   PATCH  /api/leads/:id                — update lead
 *   DELETE /api/leads/:id                — delete lead
 *   GET    /api/leads/:id/card           — get customer card
 *   POST   /api/leads/:id/card           — save customer card
 *   GET    /api/leads/mailing            — mailing list
 *   POST   /api/leads/mailing            — add to mailing
 *   DELETE /api/leads/mailing/:id        — remove from mailing
 */
const { collectedMinorSql, bookingPaymentState } = require('../services/leadBookingPayment');
const { lockLead, requireActiveLead, leadCustomerChoices, resolveChoice, matchesLeadContact, bookingReceipts, directIds } = require('../services/leadBookingWrite');
const router = require('express').Router();
const crypto = require('crypto');
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { notifyNewLead } = require('../services/leadNotifier');
const { takeLead, takeLoserMessage, TAKE_RESULT } = require('../services/leadTake');
const { authenticateToken, canUseAction, requireAction, requirePageCapability } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { resolveLeadConversationContext } = require('../services/leadConversationResolver');
const {
    linkManualConversationPreservingLegacyOrigin,
    setLeadPrimaryConversation,
} = require('../services/leadConversationLinks');
const { redactRevenueFieldKeys } = require('../services/revenueAccessPolicy');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { buildTaskVisibilityScope } = require('../services/taskPolicy');
const { getAssignableTaskOwner } = require('../services/taskExecution');
const { businessRecipientSql, businessUserAccessSql } = require('../services/businessUserAccess');
const {
    LEAD_OPEN_STAGES,
    LEAD_FINISHED_STAGES,
    LEAD_RETURN_LATER_TYPE,
    LEAD_BULK_MAX_IDS,
    qaLeadSql,
    serviceAccountSql,
    isTruthyFlag,
    leadListSortSql,
    leadOpenStageTotal,
    leadConversionRate,
    normalizeLeadBulkIds,
    normalizeIsoDate
} = require('../services/leadBoardFilters');
const { loadLeadPathStats } = require('../services/leadPathStats');
const {
    DEFAULT_BUSINESS_CONTEXT,
    normalizeBusinessContext,
    businessContextFromRequest,
    requireBusinessContext,
    pushBusinessScopeCondition,
    resolveBusinessScope,
    requireBusinessScope,
    requireWritableBusinessScope
} = require('../services/businessContext');
const { normalizeCustomerSource, getCustomerSourceLabel } = require('../services/customerSource');
const { leadTextSearchSql } = require('../services/customerSearchQuery');
const { normalizePhone, normalizedPhoneSql, validPhoneSql } = require('../services/phone');
const {
    createMaysternyaBotBooking,
    createMaysternyaAvailabilityResponse,
    isMaysternyaBookingDryRun
} = require('../services/maysternyaBookingWebhook');
const { recordCompatibilityTelemetrySafe } = require('../services/businessCutover');
const {
    validateChildBirthday,
    replaceCustomerChildren,
    buildCustomerChildrenProjection,
    buildLegacyChildSnapshot,
    savedChildName,
    customerChildrenNameDisplay,
    customerChildrenBirthdayDisplay,
    isCustomerChildrenStorageMissing
} = require('../services/customerChildren');
const {
    LeadStageTransitionError,
    transitionLeadStage
} = require('../services/leadStageTransition');

function getTaskEngine() { return require('../services/taskEngine'); }
function getBanquetDeposits() { return require('../services/banquetDeposits'); }

const {
    archiveRecord,
    archiveResponse,
    archiveViewSql,
    parseArchiveView,
    restoreRecord
} = require('../services/recordArchive');

const log = createLogger('Leads');

function hasOwnBodyField(req, field) {
    return Object.prototype.hasOwnProperty.call(req.body || {}, field);
}

function requireRevenueForExplicitFields(...fields) {
    return (req, res, next) => {
        if (canUseAction(req.user, 'view_revenue')) return next();
        if (!fields.some(field => hasOwnBodyField(req, field))) return next();
        return res.status(403).json({ error: 'Insufficient permissions' });
    };
}

function stripLeadPotentialFields(value) {
    if (Array.isArray(value)) return value.map(stripLeadPotentialFields);
    if (!value || typeof value !== 'object') return value;
    if (value instanceof Date || Buffer.isBuffer(value)) return value;

    const stripped = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        const normalizedKey = String(key).replace(/[^a-z0-9]/gi, '').toLowerCase();
        if (normalizedKey === 'potentialvalue' || normalizedKey === 'paymentstate') continue;
        stripped[key] = stripLeadPotentialFields(nestedValue);
    }
    return stripped;
}

function stripLegacyCustomerCardBudgetLines(value) {
    if (typeof value === 'string') {
        if (!value.includes('[legacy customer_card:')) return value;
        return value
            .split(/\n{2,}/)
            .map(section => {
                if (!section.includes('[legacy customer_card:')) return section;
                return section
                    .split('\n')
                    .filter(line => !/^\s*Бюджет\s*:/iu.test(line))
                    .join('\n');
            })
            .filter(Boolean)
            .join('\n\n');
    }
    if (Array.isArray(value)) return value.map(stripLegacyCustomerCardBudgetLines);
    if (!value || typeof value !== 'object') return value;
    if (value instanceof Date || Buffer.isBuffer(value)) return value;

    return Object.fromEntries(
        Object.entries(value).map(([key, nestedValue]) => [key, stripLegacyCustomerCardBudgetLines(nestedValue)])
    );
}

function shapeRevenueResponse(req, res, next) {
    if (canUseAction(req.user, 'view_revenue')) return next();
    const sendJson = res.json.bind(res);
    res.json = payload => sendJson(stripLegacyCustomerCardBudgetLines(
        stripLeadPotentialFields(redactRevenueFieldKeys(payload))
    ));
    return next();
}

const LEAD_ASSIGNEE_ROLES = ['creator', 'director', 'vice_director', 'senior_manager', 'manager', 'marketer', 'admin'];

// Auto-sync status when pipeline_stage changes
const STAGE_TO_STATUS = {
    new: 'new',
    contacted: 'contact',
    info_sent: 'contact',
    deal: 'proposal',
    deposit_received: 'booked',
    waiting: 'booked',
    completed: 'completed',
    closed: 'completed',
    lost: 'lost'
};

const STATUS_TO_STAGE = {
    new: 'new',
    contact: 'contacted',
    proposal: 'deal',
    booked: 'deposit_received',
    completed: 'completed',
    lost: 'lost'
};

const PIPELINE_STAGE_ORDER = [
    'new',
    'contacted',
    'info_sent',
    'deal',
    'deposit_received',
    'waiting',
    'completed',
    'closed',
    'lost'
];

const VALID_PIPELINE_STAGES = new Set(PIPELINE_STAGE_ORDER);
const CUSTOMER_CARD_PIPELINE_STAGES = new Set([
    'deal',
    'deposit_received',
    'waiting',
    'completed',
    'closed'
]);
const VALID_LEAD_STATUSES = new Set(Object.keys(STATUS_TO_STAGE));
const LEAD_TYPE_ORDER = [
    'quality',
    'spam',
    'collaboration',
    'informational',
    'low_quality'
];
const VALID_LEAD_TYPES = new Set(LEAD_TYPE_ORDER);
const SALES_LEAD_TYPE = 'quality';
const NON_SALES_LEAD_TYPES = LEAD_TYPE_ORDER.filter(type => type !== SALES_LEAD_TYPE);
const LEAD_TYPE_WORKFLOW = {
    spam: {
        pipelineStage: 'lost',
        lostReason: 'Спам'
    },
    collaboration: {
        pipelineStage: 'contacted'
    },
    informational: {
        pipelineStage: 'lost',
        lostReason: 'Інформаційний запит'
    },
    low_quality: {
        pipelineStage: 'lost',
        lostReason: 'Неякісний лід'
    }
};
const LEADS_DEFAULT_LIMIT = 100;
const LEADS_MAX_LIMIT = 500;
const LEAD_EVENT_GUEST_MAX = 200;

const PIPELINE_STAGE_ORDER_SQL = `CASE COALESCE(l.pipeline_stage, 'new')
    ${PIPELINE_STAGE_ORDER.map((stage, index) => `WHEN '${stage}' THEN ${index + 1}`).join(' ')}
    ELSE 999
END`;

const LEAD_STATUS_FROM_STAGE_SQL = `CASE COALESCE(pipeline_stage, 'new')
    ${Object.entries(STAGE_TO_STATUS).map(([stage, status]) => `WHEN '${stage}' THEN '${status}'`).join(' ')}
    ELSE COALESCE(status, 'new')
END`;

const LEAD_EVENT_PREFERENCE_JSON_SQL = `CASE WHEN lep.id IS NULL THEN NULL ELSE json_build_object(
    'id', lep.id,
    'lead_id', lep.lead_id,
    'business_context', lep.business_context,
    'preferred_date', lep.preferred_date,
    'children_count', lep.children_count,
    'adults_count', lep.adults_count,
    'notes', lep.notes,
    'created_at', lep.created_at,
    'updated_at', lep.updated_at
) END`;

const LEAD_GUEST_SUMMARY_PREFIX_PATTERN = /^\s*\u0413\u043e\u0441\u0442\u0456\s+\u043d\u0430\s+\u0431\u0430\u0436\u0430\u043d\u0443\s+\u0434\u0430\u0442\u0443:/i;

function emptyStatusStats() {
    return Object.fromEntries(Object.values(STAGE_TO_STATUS).map(status => [status, 0]));
}

function emptyStageStats() {
    return Object.fromEntries(PIPELINE_STAGE_ORDER.map(stage => [stage, 0]));
}

function emptyLeadTypeStats() {
    return Object.fromEntries(LEAD_TYPE_ORDER.map(type => [type, 0]));
}

const OPTIONAL_WORKSPACE_ERROR_CODES = new Set(['42P01', '42703', '42883']);
const MAYSTERNYA_WEBHOOK_SOURCES = new Set([
    'maysternya_bot',
    'maysternya_site',
    'maysternya_site_test'
]);

const UNIVERSAL_WEBHOOK_TOKEN = process.env.UNIVERSAL_WEBHOOK_TOKEN || '';

function ensureBusinessContext(req, res) {
    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return null;
    if (scope.mode !== 'single') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            requireWritableBusinessScope(req, res, scope);
        } else {
            res.status(400).json({
                success: false,
                error: 'This endpoint requires one active business context',
                code: 'single_business_required'
            });
        }
        return null;
    }
    const businessContext = businessContextFromRequest(req);
    if (!requireBusinessContext(req, res, businessContext)) return null;
    return businessContext;
}

function ensureBusinessScope(req, res) {
    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return null;
    return scope;
}

// X-11: every lead listing/counter goes through this scope, so archived leads
// stay hidden by default; the list passes archiveView 'archived' for the archive.
function leadScopeCondition(params, businessScope, alias = 'l', { archiveView = 'active' } = {}) {
    const scopeSql = pushBusinessScopeCondition(params, businessScope || DEFAULT_BUSINESS_CONTEXT, alias);
    return `(${scopeSql} AND ${archiveViewSql(archiveView, alias)})`;
}

function bearerTokenFromHeader(value) {
    const text = cleanText(value);
    if (!text) return null;
    const match = text.match(/^Bearer\s+(.+)$/i);
    return match ? match[1].trim() : null;
}

function timingSafeTextEqual(actual, expected) {
    if (!actual || !expected) return false;
    const actualBuffer = Buffer.from(String(actual), 'utf8');
    const expectedBuffer = Buffer.from(String(expected), 'utf8');
    return actualBuffer.length === expectedBuffer.length
        && crypto.timingSafeEqual(actualBuffer, expectedBuffer);
}

function truthyWebhookValue(value) {
    if (Array.isArray(value)) return value.some(item => truthyWebhookValue(item));
    const text = String(value ?? '').trim().toLowerCase();
    return ['1', 'true', 'yes', 'y', 'on', 'dryrun', 'dry-run', 'test'].includes(text);
}

function isUniversalWebhookDryRun(req) {
    return truthyWebhookValue(req.query?.dryRun)
        || truthyWebhookValue(req.query?.dry_run)
        || truthyWebhookValue(req.query?.test)
        || truthyWebhookValue(req.body?.dryRun)
        || truthyWebhookValue(req.body?.dry_run)
        || truthyWebhookValue(req.body?.testMode)
        || truthyWebhookValue(req.body?.test)
        || truthyWebhookValue(req.headers?.['x-crm-dry-run']);
}

function parseOptionalPositiveInt(value, fieldName) {
    if (value === undefined) return { provided: false };
    if (value === null || value === '') return { provided: true, value: null };

    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        return { provided: true, error: `${fieldName} повинен бути додатним числом` };
    }

    return { provided: true, value: parsed };
}

function parseOptionalNonNegativeInt(value, fieldName) {
    if (value === undefined) return { provided: false };
    if (value === null || value === '') return { provided: true, value: null };

    const parsed = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 2147483647) {
        return { provided: true, error: `${fieldName} повинен бути цілим невідʼємним числом` };
    }

    return { provided: true, value: parsed };
}

function normalizeKanbanOrder(value, requiredLeadId) {
    if (!Array.isArray(value)) return [];
    const leadId = Number(requiredLeadId);
    const seen = new Set();
    const ids = [];
    for (const rawId of value) {
        const id = Number(rawId);
        if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
        if (ids.length >= 300) break;
    }
    return Number.isInteger(leadId) && leadId > 0 && ids.includes(leadId) ? ids : [];
}

async function persistLeadKanbanOrder(queryable, { businessContext, stage, orderedLeadIds }) {
    const normalizedStage = cleanText(stage) || 'new';
    const ids = Array.isArray(orderedLeadIds) ? orderedLeadIds : [];
    if (!ids.length) return;

    const values = [];
    const params = [];
    ids.forEach((id, index) => {
        params.push(id, (index + 1) * 1000);
        values.push(`($${params.length - 1}::integer, $${params.length}::numeric)`);
    });
    params.push(businessContext, normalizedStage);
    const businessRef = `$${params.length - 1}`;
    const stageRef = `$${params.length}`;

    await queryable.query(
        `WITH ordered(id, position) AS (VALUES ${values.join(', ')})
         UPDATE leads l
            SET kanban_position = ordered.position
           FROM ordered
          WHERE l.id = ordered.id
            AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = ${businessRef}
            AND COALESCE(l.pipeline_stage, 'new') = ${stageRef}`,
        params
    );
}

async function applyLeadPatchTransactionGuards(queryable) {
    await queryable.query(`SET LOCAL lock_timeout = '2500ms'`);
    await queryable.query(`SET LOCAL statement_timeout = '10000ms'`);
    await queryable.query(`SET LOCAL idle_in_transaction_session_timeout = '5000ms'`);
}

async function withLeadPatchGuardedTransaction(callback) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await applyLeadPatchTransactionGuards(client);
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function runPostCommitLeadStep(label, callback, fallback = null, context = {}) {
    try {
        return await withLeadPatchGuardedTransaction(callback);
    } catch (err) {
        log.warn(`Lead patch ${label} skipped after lead update commit`, {
            leadId: context.leadId || null,
            businessContext: context.businessContext || null,
            error: err.message,
            code: err.code,
            constraint: err.constraint
        });
        return fallback;
    }
}

function kanbanOrderNotSavedWarning() {
    return {
        code: 'kanban_order_not_saved',
        retryable: true
    };
}

const LEAD_PATCH_RETRYABLE_DB_CODES = new Set(['55P03', '40P01', '57014']);

function requestIdFromHttp(req, res) {
    const requestId = res?.getHeader?.('X-Request-ID') || req?.headers?.['x-request-id'];
    return requestId ? String(requestId) : null;
}

function mapLeadPatchError(err, req, res) {
    const dbCode = String(err?.code || '');
    if (!LEAD_PATCH_RETRYABLE_DB_CODES.has(dbCode)) return null;

    const reason = dbCode === '40P01'
        ? 'deadlock_detected'
        : (dbCode === '57014' ? 'statement_timeout' : 'lock_timeout');
    const requestId = requestIdFromHttp(req, res);
    return {
        status: 409,
        payload: {
            success: false,
            code: 'lead_write_locked',
            reason,
            retryable: true,
            error: 'Лід зараз оновлюється. Спробуйте ще раз через кілька секунд.',
            ...(requestId ? { requestId } : {})
        }
    };
}

function leadPatchVersionFromBody(body = {}) {
    return cleanText(
        body.updated_at
        || body.updatedAt
        || body.lead_updated_at
        || body.leadUpdatedAt
        || body.version
    );
}

function timestampMillis(value) {
    if (!value) return null;
    const time = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(time) ? time : null;
}

function leadVersionMatches(serverValue, clientValue) {
    const serverMs = timestampMillis(serverValue);
    const clientMs = timestampMillis(clientValue);
    return serverMs !== null && clientMs !== null && serverMs === clientMs;
}

function leadConflictSnapshot(lead = {}) {
    return {
        id: lead.id,
        pipeline_stage: lead.pipeline_stage || 'new',
        status: lead.status || STAGE_TO_STATUS[lead.pipeline_stage || 'new'] || 'new',
        updated_at: lead.updated_at || null
    };
}

function makeLeadVersionConflictError(currentLead) {
    const err = new Error('Lead version conflict');
    err.statusCode = 409;
    err.code = 'lead_version_conflict';
    err.currentLead = currentLead;
    return err;
}

function leadVersionConflictPayload(err, req, res) {
    const requestId = requestIdFromHttp(req, res);
    return {
        success: false,
        code: 'lead_version_conflict',
        retryable: false,
        error: 'Лід уже змінили в іншому місці. Оновлюю дошку.',
        currentLead: leadConflictSnapshot(err.currentLead),
        ...(requestId ? { requestId } : {})
    };
}

async function ensureAssignableUser(userId, actor, businessScope) {
    if (userId === null) return true;
    const params = [userId, LEAD_ASSIGNEE_ROLES];
    const access = businessUserAccessSql(actor, params, 'users', businessScope);
    const result = await pool.query(
        `SELECT id
         FROM users
         WHERE id = $1
           AND is_active = true
           AND ${access.roleSql} = ANY($2::text[])
           ${access.condition}
         LIMIT 1`,
        params
    );
    return result.rows.length > 0;
}

async function assertScopedLeadReference(queryable, table, id, businessContext) {
    if (id === undefined || id === null || id === '') return;
    if (!['products', 'bookings', 'leads'].includes(table)) throw new Error('Unsupported lead reference');
    if (!['string', 'number'].includes(typeof id)) {
        throw new LeadStageTransitionError('Некоректне посилання на запис', {
            statusCode: 400, code: 'lead_related_record_invalid'
        });
    }
    const result = await queryable.query(
        `SELECT id FROM ${table}
         WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
         LIMIT 1 FOR SHARE`, [id, businessContext]
    );
    if (!result.rows.length) {
        throw new LeadStageTransitionError('Пов’язаний запис не знайдено в цьому бізнесі', {
            statusCode: 404, code: 'lead_related_record_not_found'
        });
    }
}

function normalizeDigits(value) {
    return String(value || '').replace(/\D/g, '');
}

function normalizeInstagram(value) {
    return String(value || '').trim().replace(/^@+/, '').toLowerCase();
}

function toDateOnly(value) {
    if (!value) return null;
    if (typeof value === 'string') return value.slice(0, 10);
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
        return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
    }
    return String(value).slice(0, 10);
}

function parseJsonArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function parseJsonObject(value) {
    if (!value) return {};
    if (typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value !== 'string') return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function cleanText(value) {
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text || null;
}

function firstClean(...values) {
    for (const value of values) {
        const text = cleanText(value);
        if (text) return text;
    }
    return null;
}

function normalizeWebhookSource(value) {
    return String(value || 'universal')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 50) || 'universal';
}

function normalizeTelegramId(value) {
    const text = cleanText(value);
    if (!text || !/^\d{1,20}$/.test(text)) return null;
    return text;
}

function normalizeDateOnly(value) {
    const dateOnly = toDateOnly(value);
    return dateOnly && /^\d{4}-\d{2}-\d{2}$/.test(dateOnly) ? dateOnly : null;
}

function hasOwnValue(source = {}, key) {
    return Object.prototype.hasOwnProperty.call(source, key);
}

function firstDefined(...values) {
    for (const value of values) {
        if (value !== undefined) return value;
    }
    return undefined;
}

function parseLeadEventGuestCount(value, fieldName) {
    if (value === undefined || value === null || value === '') return { value: 0 };
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > LEAD_EVENT_GUEST_MAX) {
        return { error: `${fieldName} повинен бути цілим числом від 0 до ${LEAD_EVENT_GUEST_MAX}` };
    }
    return { value: parsed };
}

function normalizeLeadEventPreferenceInput(body = {}) {
    const hasCamelPreference = hasOwnValue(body, 'eventPreference');
    const hasSnakePreference = hasOwnValue(body, 'event_preference');
    const hasExplicitPreference = hasCamelPreference || hasSnakePreference;
    const rawPreferenceValue = hasCamelPreference ? body.eventPreference : body.event_preference;
    const hasLegacyPreferenceFields = ['event_date', 'adults_count', 'adult_count'].some(key => hasOwnValue(body, key));
    const provided = hasExplicitPreference || hasLegacyPreferenceFields;
    if (!provided) return { provided: false };

    if (hasExplicitPreference && (rawPreferenceValue === null || rawPreferenceValue === false || rawPreferenceValue === '')) {
        return { provided: true, preference: null };
    }

    const rawPreference = hasExplicitPreference ? parseJsonObject(rawPreferenceValue) : {};
    const dateRaw = firstDefined(
        rawPreference.preferredDate,
        rawPreference.preferred_date,
        rawPreference.date,
        rawPreference.eventDate,
        rawPreference.event_date,
        hasExplicitPreference ? undefined : body.event_date
    );
    const preferredDate = normalizeDateOnly(dateRaw);
    if (dateRaw !== undefined && dateRaw !== null && dateRaw !== '' && !preferredDate) {
        return { provided: true, error: 'Некоректна бажана дата' };
    }

    const children = parseLeadEventGuestCount(firstDefined(
        rawPreference.childrenCount,
        rawPreference.children_count,
        hasExplicitPreference ? undefined : body.children_count
    ), 'children_count');
    if (children.error) return { provided: true, error: children.error };

    const adults = parseLeadEventGuestCount(firstDefined(
        rawPreference.adultsCount,
        rawPreference.adults_count,
        rawPreference.adultCount,
        rawPreference.adult_count,
        hasExplicitPreference ? undefined : body.adults_count,
        hasExplicitPreference ? undefined : body.adult_count
    ), 'adults_count');
    if (adults.error) return { provided: true, error: adults.error };

    const notes = cleanText(firstDefined(
        rawPreference.notes,
        rawPreference.note,
        rawPreference.dateNotes,
        rawPreference.date_notes
    ));

    if (!preferredDate) {
        return { provided: true, preference: null };
    }

    return {
        provided: true,
        preference: {
            preferredDate,
            childrenCount: children.value,
            adultsCount: adults.value,
            notes
        }
    };
}

function stripLeadGuestSummaryNote(notes) {
    if (notes === undefined) return undefined;
    const clean = String(notes || '')
        .split(/\r?\n/)
        .filter(line => !LEAD_GUEST_SUMMARY_PREFIX_PATTERN.test(line.trim()))
        .join('\n')
        .trim();
    return clean || null;
}

function mapLeadEventPreference(value = null) {
    const raw = parseJsonObject(value);
    const preferredDate = normalizeDateOnly(raw.preferredDate || raw.preferred_date);
    const childrenCount = Math.max(0, Number.parseInt(raw.childrenCount ?? raw.children_count ?? 0, 10) || 0);
    const adultsCount = Math.max(0, Number.parseInt(raw.adultsCount ?? raw.adults_count ?? 0, 10) || 0);
    if (!raw.id && !preferredDate && !childrenCount && !adultsCount && !cleanText(raw.notes)) return null;
    return {
        id: raw.id ?? null,
        leadId: raw.leadId ?? raw.lead_id ?? null,
        lead_id: raw.lead_id ?? raw.leadId ?? null,
        businessContext: normalizeBusinessContext(raw.businessContext || raw.business_context) || DEFAULT_BUSINESS_CONTEXT,
        business_context: normalizeBusinessContext(raw.businessContext || raw.business_context) || DEFAULT_BUSINESS_CONTEXT,
        preferredDate,
        preferred_date: preferredDate,
        childrenCount,
        children_count: childrenCount,
        adultsCount,
        adults_count: adultsCount,
        notes: cleanText(raw.notes),
        createdAt: raw.createdAt || raw.created_at || null,
        created_at: raw.created_at || raw.createdAt || null,
        updatedAt: raw.updatedAt || raw.updated_at || null,
        updated_at: raw.updated_at || raw.updatedAt || null
    };
}

function attachLeadEventPreference(row = {}) {
    const preference = mapLeadEventPreference(row.eventPreference || row.event_preference);
    if (!preference) {
        row.eventPreference = null;
        row.event_preference = null;
        return row;
    }
    row.eventPreference = preference;
    row.event_preference = preference;
    return row;
}

async function saveLeadEventPreference(queryable, { leadId, businessContext, preference }) {
    if (!preference) {
        await queryable.query(
            `DELETE FROM lead_event_preferences
             WHERE lead_id = $1
               AND business_context = $2`,
            [leadId, businessContext]
        );
        return null;
    }

    const result = await queryable.query(
        `INSERT INTO lead_event_preferences (
            lead_id,
            business_context,
            preferred_date,
            children_count,
            adults_count,
            notes
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (business_context, lead_id) DO UPDATE
        SET preferred_date = EXCLUDED.preferred_date,
            children_count = EXCLUDED.children_count,
            adults_count = EXCLUDED.adults_count,
            notes = EXCLUDED.notes,
            updated_at = NOW()
        RETURNING json_build_object(
            'id', id,
            'lead_id', lead_id,
            'business_context', business_context,
            'preferred_date', preferred_date,
            'children_count', children_count,
            'adults_count', adults_count,
            'notes', notes,
            'created_at', created_at,
            'updated_at', updated_at
        ) AS event_preference`,
        [
            leadId,
            businessContext,
            preference.preferredDate,
            preference.childrenCount,
            preference.adultsCount,
            preference.notes || null
        ]
    );
    return mapLeadEventPreference(result.rows[0]?.event_preference);
}

function normalizeLeadPatchStageStatus({ pipelineStage, status }) {
    const hasStage = pipelineStage !== undefined;
    const hasStatus = status !== undefined;
    const normalizedStage = cleanText(pipelineStage);
    const normalizedStatus = cleanText(status);

    if (hasStage) {
        if (!normalizedStage || !VALID_PIPELINE_STAGES.has(normalizedStage)) {
            return { error: 'Некоректний pipeline_stage' };
        }
        return {
            stageProvided: true,
            stage: normalizedStage,
            status: STAGE_TO_STATUS[normalizedStage]
        };
    }

    if (hasStatus) {
        if (!normalizedStatus || !VALID_LEAD_STATUSES.has(normalizedStatus)) {
            return { error: 'Некоректний status' };
        }
        const stage = STATUS_TO_STAGE[normalizedStatus];
        return {
            stageProvided: true,
            stage,
            status: STAGE_TO_STATUS[stage]
        };
    }

    return { stageProvided: false };
}

// EG-L10: list filter value for quality leads nobody has rated yet.
const LEAD_UNRATED_FILTER = 'unrated';

function normalizeLeadType(value) {
    const normalized = cleanText(value);
    if (!normalized || !VALID_LEAD_TYPES.has(normalized)) {
        return { error: 'Некоректний lead_type' };
    }
    return { value: normalized };
}

function leadTypeWorkflowRule(leadType) {
    return LEAD_TYPE_WORKFLOW[leadType] || null;
}

function shouldAddLeadToMailing(lead, stage) {
    const type = lead?.lead_type || 'quality';
    if (type === 'spam') return false;
    if (type === 'informational') return true;
    return stage === 'lost';
}

function todayKyivDateString() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
}

const COLLABORATION_TASK_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

function normalizeCollaborationTaskPriority(value) {
    const priority = cleanText(value) || 'normal';
    return COLLABORATION_TASK_PRIORITIES.has(priority) ? priority : 'normal';
}

function collaborationLeadContact(lead = {}) {
    return [
        cleanText(lead.phone),
        cleanText(lead.instagram) ? `@${String(lead.instagram).trim().replace(/^@+/, '')}` : null
    ].filter(Boolean).join(' / ');
}

function defaultCollaborationTaskTitle(lead = {}) {
    const contact = collaborationLeadContact(lead);
    return `Співпраця: ${cleanText(lead.client_name) || contact || `лід #${lead.id}`}`;
}

function defaultCollaborationTaskDescription(lead = {}, comment = '') {
    const contact = collaborationLeadContact(lead);
    return [
        `Запит на співпрацю з ліда #${lead.id}.`,
        cleanText(lead.client_name) ? `Контакт: ${cleanText(lead.client_name)}` : null,
        contact ? `Канал: ${contact}` : null,
        cleanText(lead.notes) ? `Нотатки ліда: ${String(lead.notes).slice(0, 600)}` : null,
        cleanText(comment) ? `Коментар менеджера: ${cleanText(comment)}` : null
    ].filter(Boolean).join('\n');
}

function buildCollaborationTaskPayload(lead, body = {}, owner = {}, user = {}, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const title = cleanText(body.title) || defaultCollaborationTaskTitle(lead);
    const deadline = cleanText(body.deadline);
    const date = normalizeDateOnly(body.date || deadline);
    if (!title) return { error: 'Назва задачі обовʼязкова' };
    if (!deadline || !date) return { error: 'Дедлайн задачі обовʼязковий' };

    const ownerLabel = owner.label || owner.name || owner.username || null;
    return {
        businessContext,
        title,
        description: cleanText(body.description) || defaultCollaborationTaskDescription(lead, body.comment),
        date,
        deadline,
        priority: normalizeCollaborationTaskPriority(body.priority),
        assigned_to: ownerLabel,
        owner: ownerLabel,
        owner_user_id: owner.id,
        task_type: 'human',
        category: 'operational',
        source_type: 'lead',
        source_id: String(lead.id),
        source_entity_type: 'lead',
        source_entity_id: String(lead.id),
        created_by: user?.username || user?.id || 'lead_collaboration',
        created_by_user_id: user?.id || null,
        control_meta: {
            source: 'leads.collaboration_task',
            leadTypeWorkflow: true
        },
        duplicateMode: 'reject'
    };
}

async function logCollaborationWorkflow(queryable, { oldLead, updatedLead, task, userId }) {
    const oldStage = oldLead?.pipeline_stage || 'new';
    const newStage = updatedLead?.pipeline_stage || 'contacted';
    const oldStatus = oldLead?.status || STAGE_TO_STATUS[oldStage] || 'new';
    const newStatus = updatedLead?.status || STAGE_TO_STATUS[newStage] || 'contact';
    const oldLeadType = oldLead?.lead_type || SALES_LEAD_TYPE;
    await queryable.query(`
        INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
        VALUES ($1, $2, 'status_change', $3, $4::jsonb, NOW())
    `, [
        updatedLead.id,
        userId || null,
        `Lead type workflow: ${oldLeadType} -> collaboration`,
        JSON.stringify({
            oldLeadType,
            newLeadType: 'collaboration',
            oldStage,
            newStage,
            oldStatus,
            newStatus,
            taskId: task?.id || null,
            source: 'leads.collaboration_task'
        })
    ]);
}

function runAfterCommitCallbacks(callbacks = []) {
    callbacks.forEach(callback => {
        try { callback(); }
        catch (err) { log.error('Lead collaboration after-commit callback failed', err); }
    });
}

function parseLeadListLimit(value) {
    const parsed = parseInt(value, 10);
    if (!Number.isInteger(parsed) || parsed <= 0) return LEADS_DEFAULT_LIMIT;
    return Math.min(parsed, LEADS_MAX_LIMIT);
}

function parseLeadListOffset(value) {
    const parsed = parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

function buildLeadListFilters(query, businessScope) {
    const { status, assigned_to, source, search, pipeline_stage, lead_type, attention, lifecycle } = query;
    const conditions = [];
    const params = [];
    conditions.push(leadScopeCondition(params, businessScope, 'l', { archiveView: parseArchiveView(query) }));

    if (pipeline_stage) {
        const normalizedStage = cleanText(pipeline_stage);
        if (!normalizedStage || !VALID_PIPELINE_STAGES.has(normalizedStage)) {
            return { error: 'Некоректний pipeline_stage' };
        }
        params.push(normalizedStage);
        conditions.push(`COALESCE(l.pipeline_stage, 'new') = $${params.length}`);
    }
    if (status && !pipeline_stage) {
        const normalizedStatus = cleanText(status);
        if (!normalizedStatus || !VALID_LEAD_STATUSES.has(normalizedStatus)) {
            return { error: 'Некоректний status' };
        }
        const matchingStages = PIPELINE_STAGE_ORDER.filter(stage => STAGE_TO_STATUS[stage] === normalizedStatus);
        if (!matchingStages.includes(STATUS_TO_STAGE[normalizedStatus])) matchingStages.push(STATUS_TO_STAGE[normalizedStatus]);
        params.push(matchingStages);
        conditions.push(`COALESCE(l.pipeline_stage, 'new') = ANY($${params.length}::text[])`);
    }
    if (assigned_to) {
        const assignedId = parseInt(assigned_to, 10);
        if (!Number.isInteger(assignedId)) return { error: 'Оберіть відповідального зі списку' };
        params.push(assignedId);
        conditions.push(`l.assigned_to = $${params.length}`);
    }
    if (source) {
        params.push(source);
        conditions.push(`l.source = $${params.length}`);
    }
    if (lead_type) {
        // EG-L10: "unrated" is a marker on a quality lead, not a type of its own.
        const unratedOnly = cleanText(lead_type) === LEAD_UNRATED_FILTER;
        const normalizedLeadType = normalizeLeadType(unratedOnly ? SALES_LEAD_TYPE : lead_type);
        if (normalizedLeadType.error) return { error: normalizedLeadType.error };
        params.push(normalizedLeadType.value);
        conditions.push(`COALESCE(NULLIF(l.lead_type, ''), '${SALES_LEAD_TYPE}') = $${params.length}${unratedOnly ? ' AND l.lead_type_unrated' : ''}`);
    }
    if (attention) {
        const normalizedAttention = cleanText(attention);
        if (normalizedAttention !== 'stale_contact_48h') {
            return { error: 'Некоректний attention' };
        }
        conditions.push(`COALESCE(l.last_contact_at, l.created_at) < NOW() - INTERVAL '48 hours'`);
    }
    const normalizedLifecycle = lifecycle ? cleanText(lifecycle) : '';
    if (lifecycle && normalizedLifecycle !== 'active' && normalizedLifecycle !== 'finished') {
        return { error: 'Некоректний lifecycle' };
    }
    if (normalizedLifecycle === 'finished' && !attention) {
        // Board "Завершені" group: completed, closed and lost leads only.
        params.push([...LEAD_FINISHED_STAGES]);
        conditions.push(`COALESCE(l.pipeline_stage, 'new') = ANY($${params.length}::text[])`);
    } else if (normalizedLifecycle || attention) {
        // Dashboard active/stale counts share the canonical WorkQueue terminal-stage boundary.
        params.push(['completed', 'closed', 'lost']);
        conditions.push(`COALESCE(l.pipeline_stage, 'new') <> ALL($${params.length}::text[])`);
    }
    if (isTruthyFlag(query.exclude_test)) {
        // X-10: QA/test leads stay in the database; the board hides them by default.
        conditions.push(`NOT ${qaLeadSql('l')}`);
    }
    if (isTruthyFlag(query.return_later)) {
        params.push(LEAD_RETURN_LATER_TYPE);
        conditions.push(`EXISTS (
            SELECT 1
            FROM lead_interactions rli
            WHERE rli.lead_id = l.id
              AND rli.type = $${params.length}
              AND rli.follow_up_date IS NOT NULL
              AND COALESCE(rli.follow_up_done, false) = false
        )`);
    }
    if (search) {
        conditions.push(leadTextSearchSql(search, params));
    }
    if (query.event_date) {
        params.push(query.event_date);
        conditions.push(`l.event_date::date = $${params.length}::date`);
    }

    return {
        where: conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '',
        params
    };
}

function leadListOrderSql(order, sort) {
    return order === 'kanban'
        ? `ORDER BY ${PIPELINE_STAGE_ORDER_SQL}, l.kanban_position ASC NULLS FIRST, l.created_at DESC`
        : `ORDER BY ${leadListSortSql(sort)}`;
}

async function fetchLeadList({ businessScope, query = {}, order = query.order, sort = query.sort, limit, offset }) {
    const filters = buildLeadListFilters(query, businessScope);
    if (filters.error) return { error: filters.error };

    const countResult = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM leads l
         ${filters.where}`,
        filters.params
    );
    const total = parseInt(countResult.rows[0]?.total || 0, 10);
    const effectiveLimit = parseLeadListLimit(limit ?? query.limit);
    const effectiveOffset = parseLeadListOffset(offset ?? query.offset);
    const params = [...filters.params, effectiveLimit, effectiveOffset];
    const limitRef = `$${params.length - 1}`;
    const offsetRef = `$${params.length}`;
    const result = await pool.query(`
        SELECT l.*, u.name AS assigned_name, p.label AS program_name,
               COALESCE(l.potential_value, latest_card.budget_approx) AS budget_approx,
               ${LEAD_EVENT_PREFERENCE_JSON_SQL} AS event_preference,
               ${qaLeadSql('l')} AS is_test,
               -- L-07: the board hides «Забронювати» while the lead's booking is live.
               (SELECT LOWER(COALESCE(NULLIF(BTRIM(lb.status), ''), 'confirmed'))
                  FROM bookings lb
                 WHERE lb.id = l.booking_id
                   AND COALESCE(lb.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
                 LIMIT 1) AS linked_booking_status,
               COALESCE(lead_activity.stage_entered_at::timestamptz, l.created_at::timestamptz) AS stage_entered_at,
               GREATEST(
                   l.created_at::timestamptz,
                   l.updated_at::timestamptz,
                   l.last_contact_at::timestamptz,
                   lead_activity.last_interaction_at::timestamptz
               ) AS last_activity_at,
               lead_activity.return_at
        FROM leads l
        LEFT JOIN users u ON l.assigned_to = u.id
        LEFT JOIN products p ON l.program_id = p.id
          AND COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
        LEFT JOIN LATERAL (
            SELECT lep.*
            FROM lead_event_preferences lep
            WHERE lep.lead_id = l.id
              AND lep.business_context = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
            ORDER BY lep.updated_at DESC NULLS LAST, lep.id DESC
            LIMIT 1
        ) lep ON true
        LEFT JOIN LATERAL (
            SELECT cc.budget_approx
            FROM customer_cards cc
            WHERE cc.lead_id = l.id
              AND COALESCE(cc.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
              AND cc.budget_approx IS NOT NULL
            ORDER BY cc.updated_at DESC NULLS LAST, cc.id DESC
            LIMIT 1
        ) latest_card ON true
        LEFT JOIN LATERAL (
            -- L-02: time on stage and last movement come from the interaction log
            -- (stage changes, calls, notes); L-11: the open "return later" reminder.
            SELECT
                MAX(li.created_at) FILTER (
                    WHERE li.type = 'status_change'
                      AND li.details->>'newStage' = COALESCE(NULLIF(l.pipeline_stage, ''), 'new')
                ) AS stage_entered_at,
                MAX(li.created_at) AS last_interaction_at,
                MIN(li.follow_up_date) FILTER (
                    WHERE li.type = '${LEAD_RETURN_LATER_TYPE}'
                      AND COALESCE(li.follow_up_done, false) = false
                ) AS return_at
            FROM lead_interactions li
            WHERE li.lead_id = l.id
        ) lead_activity ON true
        ${filters.where}
        ${leadListOrderSql(order, sort)}
        LIMIT ${limitRef} OFFSET ${offsetRef}
    `, params);

    return {
        leads: result.rows.map(attachLeadEventPreference),
        pagination: {
            total,
            limit: effectiveLimit,
            offset: effectiveOffset,
            nextOffset: effectiveOffset + result.rows.length,
            hasMore: effectiveOffset + result.rows.length < total
        }
    };
}

function normalizeTextList(value) {
    if (Array.isArray(value)) {
        return value.map(cleanText).filter(Boolean).slice(0, 12);
    }
    const parsed = parseJsonArray(value);
    if (parsed.length) return parsed.map(cleanText).filter(Boolean).slice(0, 12);
    const text = cleanText(value);
    return text ? text.split(/[,;]+/).map(cleanText).filter(Boolean).slice(0, 12) : [];
}

function normalizeUtm(raw = {}) {
    const utm = parseJsonObject(raw.utm);
    const mapped = {
        source: firstClean(utm.source, utm.utm_source, raw.utm_source, raw.utmSource),
        medium: firstClean(utm.medium, utm.utm_medium, raw.utm_medium, raw.utmMedium),
        campaign: firstClean(utm.campaign, utm.utm_campaign, raw.utm_campaign, raw.utmCampaign),
        content: firstClean(utm.content, utm.utm_content, raw.utm_content, raw.utmContent),
        term: firstClean(utm.term, utm.utm_term, raw.utm_term, raw.utmTerm)
    };
    return Object.fromEntries(Object.entries(mapped).filter(([, value]) => Boolean(value)));
}

function normalizeUniversalWebhookEnvelope(body = {}) {
    const root = parseJsonObject(body);
    const payload = parseJsonObject(
        root.payload
        || root.data
        || root.event_payload
        || root.eventPayload
        || root.record
    );
    const lead = parseJsonObject(root.lead || payload.lead || payload.customer_lead || payload.customerLead);
    const booking = parseJsonObject(root.booking || payload.booking || payload.appointment || payload.session);
    const customer = parseJsonObject(
        root.customer
        || root.client
        || payload.customer
        || payload.client
        || lead.customer
        || booking.customer
        || booking.client
    );
    const contact = parseJsonObject(
        root.contact
        || payload.contact
        || lead.contact
        || customer.contact
        || booking.contact
    );
    const telegram = parseJsonObject(root.telegram || payload.telegram || lead.telegram || customer.telegram || contact.telegram);

    const eventType = firstClean(
        root.event_type,
        root.eventType,
        root.event,
        root.type,
        payload.event_type,
        payload.eventType,
        payload.event,
        payload.type
    );
    const eventId = firstClean(
        root.event_id,
        root.eventId,
        root.id,
        payload.event_id,
        payload.eventId
    );
    const bookingId = firstClean(
        root.booking_id,
        root.bookingId,
        payload.booking_id,
        payload.bookingId,
        booking.id,
        booking.external_id,
        booking.externalId
    );
    const leadId = firstClean(
        root.lead_id,
        root.leadId,
        payload.lead_id,
        payload.leadId,
        lead.id,
        lead.external_id,
        lead.externalId
    );

    return {
        ...root,
        ...payload,
        ...lead,
        ...customer,
        ...contact,
        telegram,
        crm_event_type: eventType || null,
        crm_event_id: eventId || null,
        crm_booking_id: bookingId || null,
        crm_lead_id: leadId || null,
        external_id: firstClean(
            root.external_id,
            root.externalId,
            payload.external_id,
            payload.externalId,
            lead.external_id,
            lead.externalId,
            leadId,
            booking.lead_external_id,
            booking.leadExternalId,
            bookingId ? `booking:${bookingId}` : null
        ),
        lead_id: leadId,
        booking_id: bookingId,
        name: firstClean(root.name, root.client_name, payload.name, payload.client_name, lead.name, customer.name, contact.name),
        client_name: firstClean(root.client_name, root.clientName, payload.client_name, payload.clientName, lead.client_name, lead.clientName, customer.name),
        phone: firstClean(root.phone, payload.phone, lead.phone, customer.phone, contact.phone, booking.phone),
        telegram_id: firstClean(root.telegram_id, root.telegramId, payload.telegram_id, payload.telegramId, lead.telegram_id, customer.telegram_id, telegram.id, telegram.user_id),
        telegram_username: firstClean(root.telegram_username, root.telegramUsername, payload.telegram_username, payload.telegramUsername, lead.telegram_username, customer.telegram_username, telegram.username),
        contact_channels: root.contact_channels ?? root.contactChannels ?? payload.contact_channels ?? payload.contactChannels ?? lead.contact_channels ?? customer.contact_channels,
        request_topic: firstClean(root.request_topic, root.requestTopic, payload.request_topic, payload.requestTopic, lead.request_topic, customer.request_topic),
        topic: firstClean(root.topic, payload.topic, lead.topic, booking.topic),
        session_type: firstClean(root.session_type, root.sessionType, payload.session_type, payload.sessionType, lead.session_type, booking.session_type, booking.service, booking.service_name),
        booking_date: firstClean(root.booking_date, root.bookingDate, payload.booking_date, payload.bookingDate, booking.booking_date, booking.bookingDate, booking.date, root.date, payload.date),
        booking_time: firstClean(root.booking_time, root.bookingTime, payload.booking_time, payload.bookingTime, booking.booking_time, booking.bookingTime, booking.time, root.time, payload.time),
        message: firstClean(root.message, payload.message, lead.message, booking.message, root.comment, payload.comment, root.notes, payload.notes),
        status: firstClean(root.status, payload.status, lead.status, booking.status),
        payment_status: firstClean(root.payment_status, root.paymentStatus, payload.payment_status, payload.paymentStatus, booking.payment_status, booking.paymentStatus),
        amount: firstClean(root.amount, payload.amount, booking.amount, booking.price, booking.total),
        raw_envelope: root
    };
}

function buildLeadInboundMetadata(row = {}) {
    const raw = parseJsonObject(row.raw_payload);
    const normalized = parseJsonObject(raw.normalized);
    const contactChannels = normalizeTextList(
        normalized.contact_channels
        ?? raw.contact_channels
        ?? raw.contactChannels
        ?? raw.channels
    );
    return {
        externalId: firstClean(row.external_id, raw.external_id, raw.externalId, raw.lead_id, raw.leadId),
        eventType: firstClean(normalized.crm_event_type, raw.crm_event_type, raw.crmEventType, raw.event_type, raw.eventType, raw.event),
        eventId: firstClean(normalized.crm_event_id, raw.crm_event_id, raw.crmEventId, raw.event_id, raw.eventId),
        bookingId: firstClean(normalized.crm_booking_id, raw.crm_booking_id, raw.crmBookingId, raw.booking_id, raw.bookingId),
        inquiryId: firstClean(raw.inquiryId, raw.inquiry_id, raw.requestId, raw.request_id),
        email: firstClean(raw.email, raw.contact_email, raw.contactEmail),
        page: firstClean(raw.page, raw.page_url, raw.pageUrl, raw.url, raw.referrer),
        topic: firstClean(normalized.request_topic, raw.request_topic, raw.requestTopic, raw.topic, raw.subject),
        message: firstClean(raw.message, raw.comment, raw.notes, raw.description),
        sessionType: firstClean(normalized.session_type, raw.session_type, raw.sessionType, raw.record_type, raw.booking_type),
        bookingTime: firstClean(normalized.booking_time, raw.booking_time, raw.bookingTime, raw.slot_time, raw.time),
        contactChannels,
        utm: normalizeUtm(raw),
        createdAt: firstClean(raw.createdAt, raw.created_at)
    };
}

function stripAt(value) {
    const text = cleanText(value);
    return text ? text.replace(/^@+/, '') : null;
}

function normalizeUniversalWebhookPayload(body = {}, sourceChannel = 'universal') {
    const normalizedBody = normalizeUniversalWebhookEnvelope(body);
    const telegram = normalizedBody.telegram && typeof normalizedBody.telegram === 'object'
        ? normalizedBody.telegram
        : {};
    const telegramId = normalizeTelegramId(firstClean(
        normalizedBody.telegram_id,
        normalizedBody.telegramId,
        normalizedBody.tg_id,
        normalizedBody.tgId,
        telegram.id,
        telegram.user_id,
        normalizedBody.telegram?.id,
        normalizedBody.telegram?.user_id
    ));
    const telegramUsername = stripAt(firstClean(
        normalizedBody.telegram_username,
        normalizedBody.telegramUsername,
        normalizedBody.tg_username,
        normalizedBody.username,
        telegram.username,
        normalizedBody.telegram?.username
    ));
    const phone = firstClean(
        normalizedBody.phone,
        normalizedBody.phone_number,
        normalizedBody.phoneNumber,
        normalizedBody.contact_phone,
        normalizedBody.contactPhone,
        normalizedBody.contact,
        normalizedBody.contact_value,
        normalizedBody.contactValue
    );
    const whatsapp = firstClean(normalizedBody.whatsapp, normalizedBody.whatsapp_phone, normalizedBody.whatsappPhone);
    const name = firstClean(normalizedBody.name, normalizedBody.client_name, normalizedBody.clientName, normalizedBody.full_name, normalizedBody.fullName);
    const requestTopic = firstClean(normalizedBody.request_topic, normalizedBody.requestTopic, normalizedBody.topic, normalizedBody.subject);
    const sessionType = firstClean(normalizedBody.session_type, normalizedBody.sessionType, normalizedBody.record_type, normalizedBody.booking_type);
    const bookingDate = normalizeDateOnly(firstClean(normalizedBody.booking_date, normalizedBody.bookingDate, normalizedBody.slot_date, normalizedBody.date));
    const bookingTime = firstClean(normalizedBody.booking_time, normalizedBody.bookingTime, normalizedBody.slot_time, normalizedBody.time);
    const message = firstClean(normalizedBody.message, normalizedBody.comment, normalizedBody.notes, normalizedBody.description);
    const externalId = firstClean(normalizedBody.external_id, normalizedBody.externalId, normalizedBody.lead_id, normalizedBody.leadId);
    const contactChannels = normalizeTextList(normalizedBody.contact_channels ?? normalizedBody.contactChannels ?? normalizedBody.channels);
    const fallbackExternalId = externalId
        || (telegramId ? `telegram:${telegramId}` : null);
    const hasContactSignal = Boolean(name || phone || telegramId || telegramUsername || whatsapp || externalId);

    return {
        contact_signal: hasContactSignal,
        client_name: name || (telegramUsername ? `@${telegramUsername}` : null) || phone || whatsapp || fallbackExternalId || 'Невідомий контакт',
        phone: phone || null,
        telegram_id: telegramId,
        telegram_username: telegramUsername,
        whatsapp: whatsapp || null,
        instagram: stripAt(normalizedBody.instagram),
        request_topic: requestTopic,
        session_type: sessionType,
        event_date: bookingDate,
        booking_time: bookingTime,
        contact_channels: contactChannels,
        message,
        external_id: fallbackExternalId,
        raw_payload: {
            ...normalizedBody.raw_envelope,
            normalized: {
                source_channel: sourceChannel,
                crm_event_type: normalizedBody.crm_event_type,
                crm_event_id: normalizedBody.crm_event_id,
                crm_booking_id: normalizedBody.crm_booking_id,
                crm_lead_id: normalizedBody.crm_lead_id,
                telegram_id: telegramId,
                telegram_username: telegramUsername,
                whatsapp: whatsapp || null,
                contact_channels: contactChannels,
                request_topic: requestTopic,
                session_type: sessionType,
                booking_date: bookingDate,
                booking_time: bookingTime
            }
        }
    };
}

function universalWebhookDryRunPreview(payload, businessContext, sourceChannel) {
    const inbound = buildLeadInboundMetadata({
        external_id: payload.external_id,
        raw_payload: payload.raw_payload
    });
    return {
        businessContext,
        sourceChannel,
        externalId: payload.external_id || inbound.externalId || null,
        eventType: inbound.eventType || null,
        eventId: inbound.eventId || null,
        inquiryId: inbound.inquiryId || null,
        clientName: payload.client_name || null,
        phone: payload.phone || null,
        email: inbound.email || null,
        page: inbound.page || null,
        topic: inbound.topic || null,
        message: inbound.message || null,
        sessionType: inbound.sessionType || null,
        contactChannels: payload.contact_channels?.length ? payload.contact_channels : inbound.contactChannels,
        utm: inbound.utm
    };
}

function formatUniversalLeadNotes(payload, sourceChannel) {
    const lines = [
        `Джерело: ${sourceChannel}`,
        payload.raw_payload?.normalized?.crm_event_type ? `CRM event: ${payload.raw_payload.normalized.crm_event_type}` : null,
        payload.raw_payload?.normalized?.crm_booking_id ? `Booking ID: ${payload.raw_payload.normalized.crm_booking_id}` : null,
        payload.request_topic ? `Тема: ${payload.request_topic}` : null,
        payload.session_type ? `Тип сесії: ${payload.session_type}` : null,
        (payload.event_date || payload.booking_time)
            ? `Запис: ${[payload.event_date, payload.booking_time].filter(Boolean).join(' ')}`
            : null,
        (payload.telegram_username || payload.telegram_id)
            ? `Telegram: ${[payload.telegram_username ? `@${payload.telegram_username}` : null, payload.telegram_id ? `ID ${payload.telegram_id}` : null].filter(Boolean).join(' / ')}`
            : null,
        payload.whatsapp ? `WhatsApp: ${payload.whatsapp}` : null,
        payload.contact_channels.length ? `Канали: ${payload.contact_channels.join(', ')}` : null,
        payload.message ? `Коментар: ${payload.message}` : null
    ];
    return lines.filter(Boolean).join('\n');
}

function formatWebhookNoteEntry(notes, sourceChannel) {
    const body = cleanText(notes);
    if (!body) return null;
    return `[${sourceChannel} ${new Date().toISOString()}]\n${body}`;
}

function hasLeadContactSignal(payload) {
    return Boolean(payload.contact_signal);
}

// Repeat inbound requests from one phone within this window update the open lead (L-18).
const WEBHOOK_PHONE_DEDUP_DAYS = 7;
const CLOSED_LEAD_STATUSES = ['booked', 'closed', 'lost'];

function getPhoneService() { return require('../services/phone'); }

// Business of an inbound webhook comes from the token, never from the request body (L-18).
// UNIVERSAL_WEBHOOK_BUSINESS_TOKENS = "business:token,business:token" gives a business its own token.
// The shared UNIVERSAL_WEBHOOK_TOKEN keeps the fixed mapping: Maysternya sources -> maysternya_doli,
// everything else -> the default business.
function parseWebhookBusinessTokens(raw = process.env.UNIVERSAL_WEBHOOK_BUSINESS_TOKENS || '') {
    const tokens = new Map();
    for (const part of String(raw).split(',')) {
        const index = part.indexOf(':');
        if (index <= 0) continue;
        const businessContext = normalizeBusinessContext(part.slice(0, index).trim());
        const token = part.slice(index + 1).trim();
        if (businessContext && token) tokens.set(token, businessContext);
    }
    return tokens;
}

function resolveWebhookTokenBusiness(token, sourceChannel) {
    if (!token) return null;
    for (const [candidate, businessContext] of parseWebhookBusinessTokens()) {
        if (timingSafeTextEqual(token, candidate)) {
            if (MAYSTERNYA_WEBHOOK_SOURCES.has(sourceChannel) && businessContext !== 'maysternya_doli') return null;
            return businessContext;
        }
    }
    if (timingSafeTextEqual(token, UNIVERSAL_WEBHOOK_TOKEN)) {
        return MAYSTERNYA_WEBHOOK_SOURCES.has(sourceChannel) ? 'maysternya_doli' : DEFAULT_BUSINESS_CONTEXT;
    }
    return null;
}

async function findExistingWebhookLead(payload, businessContext, sourceChannel = null, db = pool) {
    if (payload.external_id) {
        const exact = await db.query(
            `SELECT id FROM leads
             WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
               AND external_id = $2
               AND source_channel = $3
             LIMIT 1`,
            [businessContext, payload.external_id, sourceChannel]
        );
        if (exact.rows.length > 0) return { id: exact.rows[0].id, matchedBy: 'external_id' };
    }

    const phone = getPhoneService().normalizePhone(payload.phone);
    if (phone.valid) {
        const { normalizedPhoneSql } = getPhoneService();
        const byPhone = await db.query(
            `SELECT id FROM leads
             WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
               AND archived_at IS NULL
               AND ${normalizedPhoneSql('phone')} = $2
               AND COALESCE(status, 'new') <> ALL($3::text[])
               AND GREATEST(created_at, COALESCE(last_contact_at, created_at))
                   > NOW() - make_interval(days => $4)
             ORDER BY GREATEST(created_at, COALESCE(last_contact_at, created_at)) DESC, id DESC
             LIMIT 1`,
            [businessContext, phone.digits, CLOSED_LEAD_STATUSES, WEBHOOK_PHONE_DEDUP_DAYS]
        );
        if (byPhone.rows.length > 0) return { id: byPhone.rows[0].id, matchedBy: 'phone' };
    }

    return null;
}

async function upsertUniversalWebhookLead(payload, businessContext, sourceChannel, notes) {
    const phone = getPhoneService().normalizePhone(payload.phone);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        if (phone.valid) {
            // Serialise inbound requests of one phone so two of them cannot both create a lead.
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',
                [`lead-intake:${businessContext}:${phone.digits}`]);
        }
        const result = await upsertUniversalWebhookLeadWith(client, payload, businessContext, sourceChannel, notes);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function upsertUniversalWebhookLeadWith(db, payload, businessContext, sourceChannel, notes) {
    const existing = await findExistingWebhookLead(payload, businessContext, sourceChannel, db);
    if (existing) {
        // A lead found by phone keeps its own channel and external id; the new request lands in its notes.
        const keepIdentity = existing.matchedBy === 'phone';
        const update = await db.query(
            `UPDATE leads
                SET client_name = CASE WHEN $14::boolean THEN COALESCE(client_name, $1) ELSE COALESCE($1, client_name) END,
                    phone = COALESCE($2, phone),
                    telegram_id = COALESCE($3::bigint, telegram_id),
                    instagram = COALESCE($4, instagram),
                    source = CASE WHEN $14::boolean THEN source ELSE COALESCE($5, source) END,
                    source_channel = CASE WHEN $14::boolean THEN source_channel ELSE COALESCE($6, source_channel) END,
                    external_id = CASE WHEN $14::boolean THEN external_id ELSE COALESCE($7, external_id) END,
                    event_date = COALESCE($8::date, event_date),
                    quality_category = COALESCE($9, quality_category),
                    notes = CASE
                        WHEN $10::text IS NULL THEN notes
                        ELSE CONCAT_WS(E'\n', NULLIF(notes, ''), $10::text)
                    END,
                    raw_payload = COALESCE(raw_payload, '{}'::jsonb) || COALESCE($11::jsonb, '{}'::jsonb),
                    last_contact_at = NOW()
              WHERE id = $12
                AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $13
              RETURNING *`,
            [
                payload.client_name || null,
                payload.phone || null,
                payload.telegram_id || null,
                payload.instagram || null,
                sourceChannel,
                sourceChannel,
                payload.external_id || null,
                payload.event_date || null,
                payload.session_type || null,
                formatWebhookNoteEntry(notes, sourceChannel),
                JSON.stringify(payload.raw_payload || {}),
                existing.id,
                businessContext,
                keepIdentity
            ]
        );
        return { lead: update.rows[0] || null, created: false, matchedBy: existing.matchedBy };
    }

    const insert = await db.query(
        `INSERT INTO leads
           (business_context, client_name, phone, telegram_id, instagram,
            source, source_channel, external_id, notes, raw_payload, status,
            event_date, quality_category)
         VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9::jsonb,'new',$10::date,$11)
         ON CONFLICT (business_context, source_channel, external_id)
           WHERE external_id IS NOT NULL DO NOTHING
         RETURNING *`,
        [
            businessContext,
            payload.client_name || null,
            payload.phone || null,
            payload.telegram_id || null,
            payload.instagram || null,
            sourceChannel,
            payload.external_id || null,
            notes || null,
            JSON.stringify(payload.raw_payload || {}),
            payload.event_date || null,
            payload.session_type || null
        ]
    );
    return { lead: insert.rows[0] || null, created: insert.rows.length > 0 };
}

async function handleUniversalWebhook(req, res) {
    try {
        const token = bearerTokenFromHeader(req.headers['authorization']);
        const sourceChannel = normalizeWebhookSource(req.query.source || 'universal');
        const businessContext = resolveWebhookTokenBusiness(token, sourceChannel);
        if (!businessContext) {
            recordCompatibilityTelemetrySafe(pool, { businessContext: MAYSTERNYA_WEBHOOK_SOURCES.has(sourceChannel) ? 'maysternya_doli' : DEFAULT_BUSINESS_CONTEXT,
                entryFamily: 'provider', decisionStage: 'admission', authoritySource: 'unknown', outcome: 'denied' }, log);
            return res.status(401).json({ error: 'Unauthorized' });
        }

        recordCompatibilityTelemetrySafe(pool, { businessContext, entryFamily: 'provider', decisionStage: 'admission',
            authoritySource: 'machine_principal', outcome: 'allowed' }, log);
        const payload = normalizeUniversalWebhookPayload(req.body || {}, sourceChannel);
        const notes = formatUniversalLeadNotes(payload, sourceChannel);

        if (!hasLeadContactSignal(payload)) {
            return res.status(400).json({ error: "Потрібно ім'я або контакт" });
        }

        if (isUniversalWebhookDryRun(req)) {
            return res.json({
                ok: true,
                success: true,
                dryRun: true,
                created: false,
                updated: false,
                lead: null,
                preview: universalWebhookDryRunPreview(payload, businessContext, sourceChannel)
            });
        }

        const result = await upsertUniversalWebhookLead(payload, businessContext, sourceChannel, notes);
        if (result.created && result.lead) {
            notifyNewLead(result.lead).catch(() => {});
            log.info(`New lead #${result.lead.id} via universal [${sourceChannel}]`);
        }

        res.json({
            ok: true,
            success: true,
            created: result.created,
            updated: Boolean(result.lead && !result.created),
            lead: result.lead ? { id: result.lead.id } : null
        });
    } catch (err) {
        log.error('Universal webhook error', err);
        res.status(500).json({ error: 'Internal error' });
    }
}

async function handleMaysternyaBookingWebhook(req, res) {
    try {
        const token = bearerTokenFromHeader(req.headers['authorization']);
        if (!timingSafeTextEqual(token, UNIVERSAL_WEBHOOK_TOKEN)) {
            recordCompatibilityTelemetrySafe(pool, { businessContext: 'maysternya_doli', entryFamily: 'provider',
                decisionStage: 'admission', authoritySource: 'unknown', outcome: 'denied' }, log);
            return res.status(401).json({ error: 'Unauthorized' });
        }

        recordCompatibilityTelemetrySafe(pool, { businessContext: 'maysternya_doli', entryFamily: 'provider',
            decisionStage: 'admission', authoritySource: 'machine_principal', outcome: 'allowed' }, log);

        const result = await createMaysternyaBotBooking(req.body || {}, {
            dryRun: isMaysternyaBookingDryRun(req)
        });
        if (result.error) {
            const error = result.error;
            return res.status(error.statusCode || 400).json({
                success: false,
                ok: false,
                error: error.message || 'Maysternya booking webhook failed',
                code: error.code || 'maysternya_booking_error',
                missingFields: error.missingFields || undefined,
                conflictBookingId: error.conflictBookingId || undefined
            });
        }
        return res.json(result.response);
    } catch (err) {
        log.error('Maysternya booking webhook error', err);
        return res.status(err.statusCode || 500).json({
            success: false,
            ok: false,
            error: err.publicMessage || err.message || 'Internal error',
            code: err.code || 'internal_error'
        });
    }
}

async function handleMaysternyaAvailabilityWebhook(req, res) {
    try {
        const token = bearerTokenFromHeader(req.headers['authorization']);
        if (!timingSafeTextEqual(token, UNIVERSAL_WEBHOOK_TOKEN)) {
            recordCompatibilityTelemetrySafe(pool, { businessContext: 'maysternya_doli', entryFamily: 'provider',
                decisionStage: 'admission', authoritySource: 'unknown', outcome: 'denied' }, log);
            return res.status(401).json({ error: 'Unauthorized' });
        }

        recordCompatibilityTelemetrySafe(pool, { businessContext: 'maysternya_doli', entryFamily: 'provider',
            decisionStage: 'admission', authoritySource: 'machine_principal', outcome: 'allowed' }, log);

        const result = await createMaysternyaAvailabilityResponse(req.body || {});
        if (result.error) {
            const error = result.error;
            return res.status(error.statusCode || 400).json({
                success: false,
                ok: false,
                error: error.message || 'Maysternya availability webhook failed',
                code: error.code || 'maysternya_availability_error',
                missingFields: error.missingFields || undefined,
                conflictBookingId: error.conflictBookingId || undefined
            });
        }
        return res.json(result.response);
    } catch (err) {
        log.error('Maysternya availability webhook error', err);
        return res.status(err.statusCode || 500).json({
            success: false,
            ok: false,
            error: err.publicMessage || err.message || 'Internal error',
            code: err.code || 'internal_error'
        });
    }
}

const { normalizeLeadChildEdits, childChangeSummary } = require('../services/leadChildEdits');

async function recordChildChange(client, leadId, userId, before, after) {
    const summary = childChangeSummary(before, after);
    if (summary) await client.query(
        `INSERT INTO lead_interactions (lead_id, user_id, type, summary, details)
         VALUES ($1, $2, 'child_change', $3, '{}'::jsonb)`, [leadId, userId, summary]
    );
}

function normalizeCelebrants(value, legacy = {}) {
    const items = [];
    const rawItems = parseJsonArray(value);
    for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const name = cleanText(item.name || item.childName || item.child_name);
        const ageRaw = item.age ?? item.childAge ?? item.child_age;
        const age = ageRaw === undefined || ageRaw === null || ageRaw === ''
            ? null
            : Number(ageRaw);
        const birthday = cleanText(item.birthday || item.birthDate || item.birth_date);
        const notes = cleanText(item.notes);
        if (!name && !Number.isFinite(age) && !birthday && !notes) continue;
        items.push({
            name,
            age: Number.isFinite(age) && age >= 0 && age <= 120 ? age : null,
            birthday: birthday && /^\d{4}-\d{2}-\d{2}$/.test(birthday) ? birthday : null,
            notes,
            source: cleanText(item.source) || 'operator'
        });
        if (items.length >= 20) break;
    }

    const hasLegacyChildAge = legacy.childAge !== undefined && legacy.childAge !== null && legacy.childAge !== '';
    if (!items.length && (hasLegacyChildAge || legacy.childrenCount)) {
        items.push({
            name: null,
            age: hasLegacyChildAge && Number.isFinite(Number(legacy.childAge)) ? Number(legacy.childAge) : null,
            birthday: null,
            notes: null,
            source: 'legacy_single_child'
        });
    }

    return items;
}

function leadSocialIdentities(lead = {}) {
    const identities = [];
    const instagram = normalizeInstagram(lead.instagram);
    if (instagram) {
        identities.push({ channel: 'instagram', handle: instagram, source: 'lead_link' });
    }
    const channel = cleanText(lead.source_channel || lead.source);
    const telegram = cleanText(lead.telegram_id);
    if (channel && channel !== 'instagram') {
        identities.push({
            channel,
            handle: telegram || normalizeDigits(lead.phone) || cleanText(lead.client_name),
            source: 'lead_link'
        });
    }
    return identities.filter(identity => identity.channel && identity.handle);
}

function mergeLeadSocialIdentities(existingValue, lead = {}) {
    const items = [...parseJsonArray(existingValue), ...leadSocialIdentities(lead)];
    const merged = [];
    const seen = new Set();
    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const channel = cleanText(item.channel || item.type || item.provider);
        const handle = cleanText(item.handle || item.username || item.value || item.externalId || item.external_id);
        if (!channel || !handle) continue;
        const normalized = {
            channel: channel.toLowerCase(),
            handle: channel.toLowerCase() === 'instagram' ? handle.replace(/^@+/, '') : handle,
            source: cleanText(item.source) || 'operator'
        };
        const key = `${normalized.channel}:${normalized.handle.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(normalized);
        if (merged.length >= 12) break;
    }
    return merged;
}

function leadCustomerSource(lead = {}) {
    return normalizeCustomerSource(lead.source || lead.source_channel || 'lead', { unknownAsNull: false });
}

function leadCustomerName(lead = {}) {
    return firstClean(lead.client_name, lead.name) || `Lead #${lead.id}`;
}

function leadCustomerChildName(lead = {}) {
    const celebrants = leadCustomerChildren(lead);
    return firstClean(...celebrants.map(item => item.name));
}

function safeLeadChildBirthday(value) {
    try {
        return validateChildBirthday(value, 'lead.celebrants[].birthday');
    } catch {
        return null;
    }
}

function leadCustomerChildren(lead = {}) {
    const celebrants = normalizeCelebrants(lead.celebrants, {
        childrenCount: lead.children_count,
        childAge: lead.child_age
    });
    return celebrants
        .map(item => ({
            name: cleanText(item.name),
            birthday: safeLeadChildBirthday(item.birthday),
            ageSnapshot: Number.isInteger(item.age) ? item.age : null,
            note: cleanText(item.notes)
        }))
        .filter(item => item.name || item.birthday || item.ageSnapshot !== null || item.note);
}

async function syncLeadCelebrantsToCustomerChildren(queryable, lead = {}, customer = null, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const leadId = parseInt(lead.id, 10);
    const customerId = parseInt(customer?.id, 10);
    if (!Number.isInteger(leadId) || leadId <= 0 || !Number.isInteger(customerId) || customerId <= 0) {
        return { customer, children: [] };
    }

    const normalizedBusinessContext = normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT;
    const children = leadCustomerChildren(lead);
    const rawCelebrants = parseJsonArray(lead.celebrants);
    const legacyChildSnapshot = buildLegacyChildSnapshot(children, {
        childName: leadCustomerChildName(lead)
    });
    const syncSource = {
        sourceKind: 'lead_celebrant',
        source: 'leads.celebrants',
        copyRule: rawCelebrants.length ? 'explicit_lead_celebrants' : 'legacy_lead_child_fields',
        sourceLeadId: leadId,
        sortOrderBase: 10,
        sourcePayload: {
            source_table: 'leads',
            source_lead_id: leadId,
            source_customer_id: customerId,
            lead_celebrants: rawCelebrants,
            children_count: lead.children_count ?? null,
            child_age: lead.child_age ?? null,
            original_lead_child_name_snapshot: legacyChildSnapshot.childName
        }
    };

    const isOptionalChildSyncError = err => isCustomerChildrenStorageMissing(err)
        || (String(err?.code || '') === '23503'
            && String(err?.constraint || '') === 'customer_children_customer_id_fkey');
    const optionalChildSyncReason = err => isCustomerChildrenStorageMissing(err)
        ? 'customer_children_storage_missing'
        : 'customer_children_customer_fk_missing';
    const skippedChildSync = err => {
        const reason = optionalChildSyncReason(err);
        log.warn('Lead customer child sync skipped because customer_children sync is unavailable', {
            leadId,
            customerId,
            reason,
            error: err.message
        });
        return { customer, children: [], skipped: true, reason };
    };

    const runSync = async () => {
        const savedChildren = await replaceCustomerChildren(
            customerId,
            children,
            normalizedBusinessContext,
            syncSource,
            { client: queryable }
        );

        const updated = await queryable.query(
            `UPDATE customers
             SET child_name = CASE
                     WHEN lead_id = $4 THEN $1
                     WHEN NULLIF(child_name, '') IS NULL THEN $1
                     -- The name came from this lead and may have been removed on the card.
                     WHEN LOWER(BTRIM(child_name)) = LOWER(BTRIM($5::text)) THEN $1
                     ELSE child_name
                 END,
                 updated_at = CASE
                     WHEN lead_id = $4 OR NULLIF(child_name, '') IS NULL THEN NOW()
                     ELSE updated_at
                 END
             WHERE id = $2
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
             RETURNING *`,
            [savedChildName(savedChildren, legacyChildSnapshot.childName, normalizedBusinessContext), customerId, normalizedBusinessContext, leadId, legacyChildSnapshot.childName]
        );
        const nextCustomer = updated.rows[0] || customer;
        nextCustomer.children = buildCustomerChildrenProjection(nextCustomer, savedChildren);
        return { customer: nextCustomer, children: savedChildren };
    };

    if (queryable === pool) {
        try {
            return await runSync();
        } catch (err) {
            if (!isOptionalChildSyncError(err)) throw err;
            return skippedChildSync(err);
        }
    }

    const savepoint = 'lead_customer_child_sync';
    await queryable.query(`SAVEPOINT ${savepoint}`);
    try {
        const result = await runSync();
        await queryable.query(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
    } catch (err) {
        await queryable.query(`ROLLBACK TO SAVEPOINT ${savepoint}`).catch(() => {});
        await queryable.query(`RELEASE SAVEPOINT ${savepoint}`).catch(() => {});
        if (!isOptionalChildSyncError(err)) throw err;
        return skippedChildSync(err);
    }
}

function buildLeadCustomerNotes(lead = {}) {
    const inbound = buildLeadInboundMetadata(lead);
    const utmText = inbound.utm && Object.keys(inbound.utm).length
        ? Object.entries(inbound.utm).map(([key, value]) => `${key}=${value}`).join(', ')
        : null;
    const desiredDateParts = [
        normalizeDateOnly(lead.event_date) || cleanText(lead.event_date),
        inbound.bookingTime
    ].filter(Boolean);
    const lines = [
        `Лід #${lead.id}`,
        lead.source || lead.source_channel ? `Джерело: ${[lead.source, lead.source_channel].filter(Boolean).join(' / ')}` : null,
        inbound.externalId ? `External ID: ${inbound.externalId}` : null,
        inbound.inquiryId ? `Inquiry ID: ${inbound.inquiryId}` : null,
        inbound.email ? `Email: ${inbound.email}` : null,
        inbound.page ? `Сторінка: ${inbound.page}` : null,
        inbound.topic ? `Запит: ${inbound.topic}` : null,
        inbound.message ? `Повідомлення: ${inbound.message}` : null,
        inbound.sessionType ? `Тип сесії: ${inbound.sessionType}` : null,
        desiredDateParts.length ? `Бажана дата/час: ${desiredDateParts.join(' ')}` : null,
        lead.children_count ? `Кількість дітей: ${lead.children_count}` : null,
        lead.child_age ? `Вік дитини: ${lead.child_age}` : null,
        inbound.contactChannels?.length ? `Канали контакту: ${inbound.contactChannels.join(', ')}` : null,
        utmText ? `UTM: ${utmText}` : null,
        lead.notes ? `Нотатки ліда: ${lead.notes}` : null
    ];
    return lines.filter(Boolean).join('\n');
}

function buildLegacyCustomerCardNotes(leadId, card = {}) {
    const marker = `legacy customer_card:${card.id || leadId}`;
    const lines = [
        `[${marker}]`,
        card.event_type ? `Тип події: ${card.event_type}` : null,
        card.event_date ? `Дата події: ${normalizeDateOnly(card.event_date) || cleanText(card.event_date)}` : null,
        card.guest_count ? `Гостей: ${card.guest_count}` : null,
        card.children_count ? `Дітей: ${card.children_count}` : null,
        card.budget_approx ? `Бюджет: ${card.budget_approx}` : null,
        card.how_found ? `Звідки дізнались: ${card.how_found}` : null,
        card.email ? `Email: ${card.email}` : null,
        card.channel ? `Канал: ${card.channel}` : null,
        card.notes ? `Нотатки старої картки: ${card.notes}` : null
    ].filter(Boolean);
    return { marker, text: lines.length > 1 ? lines.join('\n') : '' };
}

function appendUniqueMarkedNote(existingValue, marker, noteValue) {
    const existing = cleanText(existingValue);
    const note = cleanText(noteValue);
    if (!note) return existing || null;
    if (existing && marker && existing.includes(marker)) return existing;
    if (!existing) return note;
    return `${existing}\n\n${note}`;
}

function upsertMarkedNote(existingValue, marker, noteValue) {
    const existing = cleanText(existingValue);
    const note = cleanText(noteValue);
    if (!note) return existing || null;
    if (!existing || !marker || !existing.includes(marker)) return appendUniqueMarkedNote(existing, marker, note);
    const parts = existing.split(/\n{2,}/);
    const index = parts.findIndex(part => part.includes(marker));
    if (index === -1) return appendUniqueMarkedNote(existing, marker, note);
    parts[index] = note;
    return parts.map(cleanText).filter(Boolean).join('\n\n') || null;
}

function appendUniqueLeadCustomerNote(existingValue, noteValue, leadId) {
    const existing = cleanText(existingValue);
    const note = cleanText(noteValue);
    if (!note) return existing || null;
    if (!existing) return note;
    if (leadId && existing.includes(`Лід #${leadId}`)) return existing;
    if (existing.includes(note)) return existing;
    return `${existing}\n${note}`;
}

async function linkLeadCustomer(queryable, {
    businessContext = DEFAULT_BUSINESS_CONTEXT,
    leadId,
    customerId,
    linkType = 'customer_card',
    source = 'lead_customer_flow',
    userId = null,
    metadata = {}
} = {}) {
    const normalizedLeadId = parseInt(leadId, 10);
    const normalizedCustomerId = parseInt(customerId, 10);
    if (!Number.isInteger(normalizedLeadId) || normalizedLeadId <= 0 || !Number.isInteger(normalizedCustomerId) || normalizedCustomerId <= 0) {
        return null;
    }
    const normalizedBusinessContext = normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT;
    const result = await queryable.query(
        `INSERT INTO lead_customer_links (business_context, lead_id, customer_id, link_type, source, metadata, created_by, updated_at)
         SELECT $1, l.id, c.id, $4, $5, $6::jsonb, $7, NOW()
         FROM leads l
         JOIN customers c ON c.id = $3
         WHERE l.id = $2
           AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
           AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
           AND c.archived_at IS NULL
         FOR SHARE OF l, c
         ON CONFLICT (business_context, lead_id, customer_id, link_type) DO UPDATE SET
             source = COALESCE(EXCLUDED.source, lead_customer_links.source),
             metadata = COALESCE(lead_customer_links.metadata, '{}'::jsonb) || COALESCE(EXCLUDED.metadata, '{}'::jsonb),
             created_by = COALESCE(lead_customer_links.created_by, EXCLUDED.created_by),
             updated_at = NOW()
         RETURNING *`,
        [
            normalizedBusinessContext,
            normalizedLeadId,
            normalizedCustomerId,
            linkType,
            source,
            JSON.stringify(metadata || {}),
            userId || null
        ]
    );
    return result.rows[0] || null;
}

function customerMatchesBusinessContext(customer, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    if (!customer) return false;
    const expected = normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT;
    const actual = normalizeBusinessContext(customer.business_context ?? customer.businessContext ?? DEFAULT_BUSINESS_CONTEXT);
    return actual === expected;
}

// Only an unambiguous durable link authorizes an automatic card update.
// The same candidate query powers the booking picker and the lead workspace.
async function resolveDealCard(db, lead, context, user, forUpdate = false) {
    const choices = await leadCustomerChoices(db, lead, context, {}, user);
    if (choices.length !== 1 || !choices[0].linked) {
        return choices.length ? { mode: 'choice_required', choices } : {};
    }
    const result = await db.query(
        `SELECT * FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2
           AND archived_at IS NULL${forUpdate ? ' FOR UPDATE' : ''}`,
        [choices[0].id, context]);
    const customer = result.rows[0];
    if (!customerMatchesBusinessContext(customer, context) || customer.archived_at || customer.id !== choices[0].id) {
        // Never turn an unavailable link into a new card.
        return { mode: 'customer_changed' };
    }
    return { customer, choices };
}

// A choice of card is not consent to copy another card's contact into it.
function leadForCard(lead, choices, id) {
    const others = choices.filter(row => row.id !== id);
    return {
        ...lead,
        phone: others.some(row => row.phone_match) ? null : lead.phone,
        instagram: others.some(row => row.instagram_match) ? null : lead.instagram
    };
}

function addDealCardResponse(response, result) {
    if (result?.customer) {
        response.customer = mapWorkspaceCustomer(result.customer);
        response.customerLinkMode = result.mode;
    } else if (result?.mode) {
        response.customerLinkMode = result.mode;
        response.customerChoices = result.choices || [];
    }
}

async function findDurablyLinkedCustomerForLead(queryable, lead, context, user) {
    const result = await resolveDealCard(queryable, lead, context, user, true);
    return result.customer || null;
}

/**
 * X-05: when a converted lead has a booking, link the booking's customer to
 * the lead. The lead_customer_links row and customers.lead_id are written in
 * the caller's transaction, so they cannot drift apart. An existing
 * customers.lead_id is kept (first lead wins); no existing data is rewritten.
 */
async function syncLeadBookingCustomer(queryable, lead = {}, businessContext = DEFAULT_BUSINESS_CONTEXT, options = {}) {
    const leadId = parseInt(lead.id, 10);
    const bookingId = lead.booking_id ?? lead.bookingId;
    if (!Number.isInteger(leadId) || leadId <= 0 || !bookingId) return null;
    const normalizedBusinessContext = normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT;
    const booking = await queryable.query(
        `SELECT customer_id FROM bookings
         WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [bookingId, normalizedBusinessContext]
    );
    const customerId = booking.rows[0]?.customer_id;
    if (!customerId || (options.expectedCustomerId !== undefined && customerId !== options.expectedCustomerId)) return null;
    const link = await linkLeadCustomer(queryable, {
        businessContext: normalizedBusinessContext,
        leadId,
        customerId,
        linkType: 'booking_customer',
        source: 'lead_booking_sync',
        userId: options.userId || null,
        metadata: { bookingId }
    });
    if (!link) return null;
    const customerSource = normalizeCustomerSource(lead.source || 'lead', { unknownAsNull: false });
    const updated = await queryable.query(
        `UPDATE customers
         SET lead_id = COALESCE(lead_id, $2),
             notes = CASE WHEN source IS NULL OR source = '' THEN CONCAT_WS(E'\n', notes, $3) ELSE notes END,
             source = COALESCE(NULLIF(source, ''), $1)
         WHERE id = $4
           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $5
         RETURNING *`,
        [customerSource, leadId,
         `Конвертований з ліду #${leadId} (${getCustomerSourceLabel(customerSource)})`,
         customerId, normalizedBusinessContext]
    );
    let customer = updated.rows[0] || null;
    if (customer) {
        const childSync = await syncLeadCelebrantsToCustomerChildren(queryable, lead, customer, normalizedBusinessContext);
        customer = childSync.customer || customer;
    }
    log.info('[Lead→Customer] booking customer linked', { leadId, customerId, businessContext: normalizedBusinessContext });
    return { mode: 'booking_customer', customer, link };
}

async function ensureDealCustomerForLead(queryable, lead = {}, businessContext = DEFAULT_BUSINESS_CONTEXT, options = {}) {
    const leadId = parseInt(lead.id, 10);
    if (!Number.isInteger(leadId) || leadId <= 0) return null;

    const normalizedBusinessContext = normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT;
    // Stage writes commit before this transaction. Serialize with manual picks
    // and use current contact fields, even if the lead changed in another tab.
    if (options.postCommit) {
        lead = await lockLead(queryable, leadId, normalizedBusinessContext);
        if (!CUSTOMER_CARD_PIPELINE_STAGES.has(lead.pipeline_stage)) return null;
    }
    requireActiveLead(lead);
    const decision = await resolveDealCard(queryable, lead, normalizedBusinessContext, options.user, true);
    if (decision.mode) return decision;
    const existing = decision.customer;
    if (existing) lead = leadForCard(lead, decision.choices, existing.id);
    const name = leadCustomerName(lead);
    const phone = cleanText(lead.phone);
    const instagram = normalizeInstagram(lead.instagram);
    const childName = leadCustomerChildName(lead);
    const source = leadCustomerSource(lead);
    const noteBlock = buildLeadCustomerNotes(lead);

    if (existing) {
        const notes = appendUniqueLeadCustomerNote(existing.notes, noteBlock, leadId);
        const updated = await queryable.query(
            `UPDATE customers
             SET name = COALESCE(NULLIF(name, ''), $1),
                 phone = COALESCE(NULLIF(phone, ''), $2),
                 instagram = COALESCE(NULLIF(instagram, ''), $3),
                 child_name = COALESCE(NULLIF(child_name, ''), $4),
                 source = COALESCE(NULLIF(source, ''), $5),
                 notes = $6,
                 lead_id = CASE WHEN lead_id IS NULL OR lead_id = $7 THEN $7 ELSE lead_id END,
                 social_identities = $8::jsonb,
                 updated_at = NOW()
             WHERE id = $9
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $10
             RETURNING *`,
            [
                name,
                phone || null,
                instagram || null,
                childName || null,
                source,
                notes,
                leadId,
                JSON.stringify(mergeLeadSocialIdentities(existing.social_identities, lead)),
                existing.id,
                normalizedBusinessContext
            ]
        );
        let customer = updated.rows[0];
        const link = await linkLeadCustomer(queryable, {
            businessContext: normalizedBusinessContext,
            leadId,
            customerId: customer?.id,
            linkType: options.linkType || 'deal_customer',
            source: options.source || 'deal_stage',
            userId: options.userId || null,
            metadata: { mode: existing.lead_id ? 'updated_existing' : 'linked_existing' }
        });
        const childSync = await syncLeadCelebrantsToCustomerChildren(queryable, lead, customer, normalizedBusinessContext);
        customer = childSync.customer || customer;
        return {
            mode: existing.lead_id ? 'updated_existing' : 'linked_existing',
            customer,
            link,
            children: childSync.children
        };
    }

    const inserted = await queryable.query(
        `INSERT INTO customers (business_context, name, phone, instagram, child_name, source, notes, lead_id, social_identities)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
         RETURNING *`,
        [
            normalizedBusinessContext,
            name,
            phone || null,
            instagram || null,
            childName || null,
            source,
            noteBlock || null,
            leadId,
            JSON.stringify(leadSocialIdentities(lead))
        ]
    );
    let customer = inserted.rows[0];
    const link = await linkLeadCustomer(queryable, {
        businessContext: normalizedBusinessContext,
        leadId,
        customerId: customer?.id,
        linkType: options.linkType || 'deal_customer',
        source: options.source || 'deal_stage',
        userId: options.userId || null,
        metadata: { mode: 'created_new' }
    });
    const childSync = await syncLeadCelebrantsToCustomerChildren(queryable, lead, customer, normalizedBusinessContext);
    customer = childSync.customer || customer;
    return {
        mode: 'created_new',
        customer,
        link,
        children: childSync.children
    };
}

function calculateDaysUntil(dateValue) {
    const dateOnly = toDateOnly(dateValue);
    if (!dateOnly) return null;
    const target = new Date(`${dateOnly}T00:00:00`);
    if (Number.isNaN(target.getTime())) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return Math.round((target - today) / 86400000);
}

async function optionalWorkspaceQuery(sql, params = []) {
    try {
        return await pool.query(sql, params);
    } catch (err) {
        if (OPTIONAL_WORKSPACE_ERROR_CODES.has(err.code)) {
            log.warn(`Workspace optional query skipped: ${err.message}`);
            return { rows: [] };
        }
        throw err;
    }
}

const LEAD_WORKSPACE_CONTRACT = Object.freeze({
    version: 'lead_workspace_v1',
    schemaChangeRequired: false,
    children: Object.freeze({
        canonicalSource: 'customer_children',
        sourceOrder: Object.freeze([
            'customer.children',
            'lead.celebrants',
            'customer.childName'
        ]),
        legacyFallback: 'customers.child_name'
    }),
    notes: Object.freeze({
        mergePolicy: 'render_as_separate_sections',
        leadNotesPath: 'lead.notes',
        customerNotesPath: 'customer.notes',
        childNotePaths: Object.freeze([
            'customer.children[].note',
            'lead.celebrants[].notes'
        ])
    })
});

function leadWorkspaceContract() {
    return {
        version: LEAD_WORKSPACE_CONTRACT.version,
        schemaChangeRequired: LEAD_WORKSPACE_CONTRACT.schemaChangeRequired,
        children: {
            canonicalSource: LEAD_WORKSPACE_CONTRACT.children.canonicalSource,
            sourceOrder: [...LEAD_WORKSPACE_CONTRACT.children.sourceOrder],
            legacyFallback: LEAD_WORKSPACE_CONTRACT.children.legacyFallback
        },
        notes: {
            mergePolicy: LEAD_WORKSPACE_CONTRACT.notes.mergePolicy,
            leadNotesPath: LEAD_WORKSPACE_CONTRACT.notes.leadNotesPath,
            customerNotesPath: LEAD_WORKSPACE_CONTRACT.notes.customerNotesPath,
            childNotePaths: [...LEAD_WORKSPACE_CONTRACT.notes.childNotePaths]
        }
    };
}

function mapWorkspaceLead(row) {
    const stage = row.pipeline_stage || 'new';
    const inbound = buildLeadInboundMetadata(row);
    const eventPreference = mapLeadEventPreference(row.event_preference);
    return {
        id: row.id,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        clientName: row.client_name,
        archivedAt: row.archived_at || null,
        phone: row.phone,
        instagram: row.instagram,
        source: row.source,
        sourceChannel: row.source_channel,
        externalId: inbound.externalId || null,
        eventType: inbound.eventType || null,
        eventId: inbound.eventId || null,
        bookingId: inbound.bookingId || null,
        inquiryId: inbound.inquiryId || null,
        email: inbound.email || null,
        page: inbound.page || null,
        topic: inbound.topic || null,
        message: inbound.message || null,
        sessionType: inbound.sessionType || null,
        bookingTime: inbound.bookingTime || null,
        contactChannels: inbound.contactChannels,
        utm: inbound.utm,
        inbound,
        notes: row.notes,
        status: row.status || STAGE_TO_STATUS[stage] || 'new',
        pipelineStage: stage,
        assignedTo: row.assigned_to,
        assignedName: row.assigned_name || row.assigned_username || null,
        substitution: row.substitution,
        leadType: row.lead_type,
        leadTypeUnrated: row.lead_type_unrated === true,
        qualityCategory: row.quality_category,
        eventDate: toDateOnly(row.event_date),
        eventPreference,
        childrenCount: row.children_count,
        childAge: row.child_age,
        celebrants: normalizeCelebrants(row.celebrants, {
            childrenCount: row.children_count,
            childAge: row.child_age
        }),
        programId: row.program_id,
        programName: row.program_name || row.program_full_name || null,
        bookingId: row.booking_id || inbound.bookingId || null,
        lostReason: row.lost_reason,
        potentialValue: row.potential_value ?? null,
        nextAction: row.next_action || null,
        nextActionAt: row.next_action_at || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        lastCallAt: row.last_call_at || null,
        returnAt: row.return_at || null,
        lastContactAt: row.last_contact_at
    };
}

function mapWorkspaceCustomer(row) {
    if (!row) return null;
    const customer = {
        id: row.id,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        name: row.name,
        phone: row.phone,
        instagram: row.instagram,
        socialIdentities: parseJsonArray(row.social_identities),
        childName: row.child_name,
        childBirthday: row.child_birthday,
        source: row.source,
        notes: row.notes,
        leadId: row.lead_id || null,
        totalBookings: parseInt(row.real_total_bookings ?? row.total_bookings ?? 0, 10) || 0,
        totalSpent: Number(row.real_total_spent ?? row.total_spent ?? 0) || 0,
        firstVisit: row.real_first_visit || row.first_visit || null,
        lastVisit: row.real_last_visit || row.last_visit || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
    if (Array.isArray(row.children)) customer.children = row.children;
    return customer;
}

function applyWorkspaceCustomerChildren(customer, childRows = []) {
    if (!customer) return null;
    const children = buildCustomerChildrenProjection(customer, childRows);
    const primary = children.find(child => child && (child.name || child.birthday || child.ageSnapshot !== null || child.note)) || null;
    return {
        ...customer,
        children,
        childName: primary?.name || customer.childName || null,
        childBirthday: primary?.birthday || customer.childBirthday || null,
        childNameDisplay: customerChildrenNameDisplay(children) || customer.childName || null,
        childBirthdayDisplay: customerChildrenBirthdayDisplay(children) || customer.childBirthday || null
    };
}

async function loadWorkspaceCustomerChildren(customerId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const id = parseInt(customerId, 10);
    if (!Number.isInteger(id) || id <= 0) return [];
    const result = await optionalWorkspaceQuery(
        `SELECT id, business_context, customer_id, lead_id, booking_id, name, birthday,
                age_snapshot, note, source_kind, source_payload, sort_order,
                dietary_tags, dietary_note, created_at, updated_at
         FROM customer_children
         WHERE customer_id = $1
           AND business_context = $2
         ORDER BY sort_order ASC, id ASC`,
        [id, normalizeBusinessContext(businessContext) || DEFAULT_BUSINESS_CONTEXT]
    );
    return result.rows || [];
}

function buildCustomerCardCompat(lead = {}, customer = null) {
    if (!lead && !customer) return null;
    return {
        deprecated: true,
        source: 'customers',
        lead_id: lead?.id || customer?.lead_id || null,
        customer_id: customer?.id || null,
        name: customer?.name || lead?.client_name || lead?.clientName || null,
        phone: customer?.phone || lead?.phone || null,
        instagram: customer?.instagram || lead?.instagram || null,
        email: null,
        channel: lead?.source_channel || lead?.sourceChannel || lead?.source || null,
        event_type: lead?.quality_category || lead?.qualityCategory || lead?.event_type || null,
        event_date: lead?.event_date || lead?.eventDate || null,
        guest_count: null,
        children_count: lead?.children_count || lead?.childrenCount || null,
        budget_approx: lead?.potential_value ?? lead?.potentialValue ?? lead?.budget_approx ?? null,
        how_found: lead?.source || null,
        notes: customer?.notes || lead?.notes || null
    };
}

function mapWorkspaceBooking(row, leadBookingId = null) {
    const isLeadBooking = Boolean(leadBookingId) && String(row.id) === String(leadBookingId);
    return {
        id: row.id,
        date: row.date,
        time: row.time,
        status: row.status,
        programName: row.program_name || row.label || row.program_code || null,
        category: row.category,
        price: row.price == null ? row.price : Number(row.price),
        room: row.room,
        kidsCount: row.kids_count,
        banquetGuests: row.banquet_guests,
        banquetAdults: row.banquet_adults,
        banquetTables: row.banquet_tables,
        banquetMenu: row.banquet_menu,
        customerId: row.customer_id,
        notes: row.notes,
        isLeadBooking,
        paymentState: bookingPaymentState(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function mapWorkspaceTask(row, leadId = null, exactBookingIds = []) {
    const sourceType = row.source_type;
    const sourceId = row.source_id;
    const exactBookingSet = new Set((exactBookingIds || []).map(id => String(id)));
    const isExactLeadTask = sourceType === 'lead' && String(sourceId || '') === String(leadId || '');
    const isExactBookingTask = sourceType === 'booking' && exactBookingSet.has(String(sourceId || ''));
    return {
        id: row.id,
        title: row.title,
        description: row.description,
        status: row.status,
        priority: row.priority,
        assignedTo: row.assigned_to,
        owner: row.owner,
        date: row.date,
        deadline: row.deadline,
        category: row.category,
        taskType: row.task_type,
        sourceType,
        sourceId,
        isExactCaseTask: Boolean(isExactLeadTask || isExactBookingTask),
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

const LANDING_NAME_MAX_LENGTH = 80;
const LANDING_PHONE_PATTERN = /^[+\d ()-]{5,20}$/;
const LANDING_PHONE_MIN_DIGITS = 5;

// The landing form is anonymous, so its contact fields are accepted only as
// plain strings and the phone only as characters a phone number can contain.
function normalizeLandingContact(body) {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const isBlank = value => value === undefined || value === null || value === '';
    if (!isBlank(input.name) && typeof input.name !== 'string') {
        return { error: 'Вкажіть ім\'я текстом' };
    }
    if (!isBlank(input.phone) && typeof input.phone !== 'string') {
        return { error: 'Вкажіть номер телефону текстом' };
    }
    const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, LANDING_NAME_MAX_LENGTH).trim();
    const phone = String(input.phone || '').replace(/\s+/g, ' ').trim();
    if (!name && !phone) {
        return { error: 'Ім\'я або телефон обов\'язкові' };
    }
    if (phone) {
        const digits = phone.replace(/\D/g, '').length;
        if (!LANDING_PHONE_PATTERN.test(phone) || digits < LANDING_PHONE_MIN_DIGITS) {
            return { error: 'Вкажіть коректний номер телефону: лише цифри, +, пробіли, дужки та дефіси' };
        }
    }
    return { name, phone };
}

// The landing form asks for the Event Genix product. Its requests go to the
// standalone product_requests queue, outside the park sales funnel (L-19).
const LANDING_DUPLICATE_WINDOW_MINUTES = 10;
const PRODUCT_REQUEST_LIST_LIMIT = 200;
const LANDING_PACKAGE_LABELS = Object.freeze({
    basic: 'Базовий',
    hr: 'HR-модуль',
    accounting: 'Бухгалтерія',
    kleshnya: 'Автоматизація парку'
});

function landingPackageLabel(value) {
    const code = String(value || '').replace(/\s+/g, ' ').trim();
    if (!code) return '';
    return LANDING_PACKAGE_LABELS[code.toLowerCase()] || code.slice(0, 40);
}

function landingNotes(body) {
    // Preserve a readable copy of the structured product request for the owner.
    const notePart = (label, value) => {
        const text = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        return text ? `${label}: ${text}` : '';
    };
    const packageLabel = landingPackageLabel(body.package);
    return [
        packageLabel ? `Пакет: ${packageLabel}` : 'Заявка з лендінгу',
        notePart('Парк', body.park),
        notePart('Зв\'язок', body.contactMethod),
        notePart('Джерело', body.source),
        body.consent === true ? 'Згода на обробку даних: так' : ''
    ].filter(Boolean).join(' · ');
}

function landingField(value, max) {
    const text = String(value || '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
    return text || null;
}

// The honeypot field is hidden from people; only bots fill it in.
function isLandingHoneypotFilled(body) {
    const value = body.website;
    if (value === undefined || value === null) return false;
    return typeof value !== 'string' || value.trim() !== '';
}

// POST /api/leads/landing — public endpoint for the Event Genix landing form (no auth required).
// Stores a product request, not a lead.
router.post('/landing', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    if (isLandingHoneypotFilled(body)) {
        // Answer like an accepted request so the bot learns nothing; store nothing.
        log.info('Landing request ignored: honeypot field filled');
        return res.json({ success: true, created: false, lead: { id: null } });
    }
    const contact = normalizeLandingContact(body);
    if (contact.error) {
        return res.status(400).json({ success: false, error: contact.error });
    }

    const { name, phone } = contact;
    const phoneDigits = phone.replace(/\D/g, '');
    const clientName = name || 'Невідомий';
    const packageLabel = landingField(landingPackageLabel(body.package), 80);
    const parkName = landingField(body.park, 160);
    const contactMethod = landingField(body.contactMethod, 160);
    const consent = body.consent === true;
    const notes = landingNotes(body);
    let client;
    let request = null;
    let duplicateOfId = null;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        if (phoneDigits) {
            // Serialise submissions of one phone so a double click cannot pass the repeat check twice.
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`landing-lead:${phoneDigits}`]);
            // A shared phone can represent distinct parks and requests. Compare the
            // normalized form fields, excluding UTM/referrer attribution on a retry.
            const recent = await client.query(`
                SELECT id FROM product_requests
                WHERE regexp_replace(COALESCE(phone, ''), '\\D', '', 'g') = $1
                  AND created_at > NOW() - make_interval(mins => $2)
                  AND client_name = $3
                  AND package_label IS NOT DISTINCT FROM $4
                  AND park_name IS NOT DISTINCT FROM $5
                  AND contact_method IS NOT DISTINCT FROM $6
                  AND consent = $7
                ORDER BY id DESC
                LIMIT 1
            `, [phoneDigits, LANDING_DUPLICATE_WINDOW_MINUTES, clientName, packageLabel, parkName, contactMethod, consent]);
            duplicateOfId = recent.rows[0]?.id || null;
        }
        if (!duplicateOfId) {
            const result = await client.query(`
                INSERT INTO product_requests
                    (client_name, phone, package_label, park_name, contact_method, source_label, consent, notes, status)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'new')
                RETURNING id, client_name, phone, package_label, park_name, contact_method, source_label, consent, notes, status, created_at
            `, [
                clientName,
                phone || null,
                packageLabel,
                parkName,
                contactMethod,
                landingField(body.source, 160),
                consent,
                notes
            ]);
            request = result.rows[0];
        }
        await client.query('COMMIT');
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        log.error('POST /leads/landing error', err);
        return res.status(500).json({ success: false, error: 'Помилка збереження заявки' });
    } finally {
        if (client) client.release();
    }

    if (duplicateOfId) {
        // A retry of the same request keeps the original ID and sends no notification.
        log.info(`Product request repeated within ${LANDING_DUPLICATE_WINDOW_MINUTES} min: request #${duplicateOfId}`);
        return res.json({ success: true, created: false, lead: { id: duplicateOfId }, request: { id: duplicateOfId } });
    }

    log.info(`Product request created: request #${request.id}`);
    // Telegram is fire-and-forget after commit; the notifier logs its own failures.
    Promise.resolve()
        .then(() => require('../services/leadNotifier').notifyProductRequest(request))
        .catch(() => {});

    // `lead` stays in the answer for the current landing script.
    res.json({ success: true, created: true, lead: { id: request.id }, request: { id: request.id } });
});

// Public provider-secret guarded webhook for external CRM/bot lead capture.
router.post('/webhook/universal', handleUniversalWebhook);

// Public provider-secret guarded webhook for Maysternya Doli bot timeline bookings.
router.post('/webhook/maysternya-booking', handleMaysternyaBookingWebhook);

// Public provider-secret guarded availability check for Maysternya Doli bot booking slots.
router.post('/webhook/maysternya-availability', handleMaysternyaAvailabilityWebhook);

// GET /api/leads/webhook/status — public read-only webhook configuration status.
router.get('/webhook/status', (req, res) => {
    res.json({
        success: true,
        webhooks: {
            telegram:  { configured: true, note: 'Built into /api/telegram/webhook (private chats)' },
            universal: {
                configured: !!UNIVERSAL_WEBHOOK_TOKEN,
                endpoint:   '/api/leads/webhook/universal?source=<name>',
                sources:    ['maysternya_bot', 'maysternya_site', 'tiktok', 'turbo', 'bnderoga', 'custom'],
                dryRun:     'Add ?dryRun=true or header X-CRM-Dry-Run: true to validate without writing a lead.',
            },
            maysternyaBooking: {
                configured: !!UNIVERSAL_WEBHOOK_TOKEN,
                endpoint: '/api/leads/webhook/maysternya-booking',
                businessContext: 'maysternya_doli',
                dryRun: 'Add ?dryRun=true or header X-CRM-Dry-Run: true to validate without creating a booking.',
            },
            maysternyaAvailability: {
                configured: !!UNIVERSAL_WEBHOOK_TOKEN,
                endpoint: '/api/leads/webhook/maysternya-availability',
                businessContext: 'maysternya_doli',
                payload: 'date_from, date_to, duration, resource_id/resource_name, timezone, business_context',
            }
        }
    });
});

// All remaining leads routes require authentication.
router.use(authenticateToken);
router.use(requirePageCapability('/sales-funnel', { readOnlyRoles: ['accountant'] }));

// Active people that can own leads in the scope. Service and QA accounts are
// never offered as owners (X-10); their existing assignments stay untouched.
async function queryLeadAssignees(user, businessScope, { ids = null } = {}) {
    const params = [LEAD_ASSIGNEE_ROLES];
    const access = businessUserAccessSql(user, params, 'users', businessScope);
    // The older access mode has no memberships: the businesses of the account decide there.
    if (!access.membershipMode) {
        const members = businessScope.selectedContexts.map(context => `(TRUE ${businessRecipientSql(context, params).condition})`);
        access.condition = `AND (${members.join(' OR ')})`;
    }
    // X-10: service/QA accounts are hidden, except the signed-in user, who can always take a lead.
    const currentUserId = Number(user?.id ?? user?.userId);
    params.push(Number.isSafeInteger(currentUserId) && currentUserId > 0 ? currentUserId : 0);
    const selfParam = params.length;
    let idsSql = '';
    if (Array.isArray(ids)) {
        params.push(ids);
        idsSql = `AND id = ANY($${params.length}::int[])`;
    }
    return pool.query(
        `SELECT id, username, name, ${access.roleSql} AS role
         FROM users
         WHERE is_active = true
           AND ${access.roleSql} = ANY($1::text[])
           AND (NOT ${serviceAccountSql('users')} OR id = $${selfParam}::int)
           ${access.condition}
           ${idsSql}
         ORDER BY
           CASE ${access.roleSql}
             WHEN 'creator' THEN 1
             WHEN 'director' THEN 2
             WHEN 'vice_director' THEN 3
             WHEN 'senior_manager' THEN 4
             WHEN 'manager' THEN 5
             WHEN 'marketer' THEN 6
             WHEN 'admin' THEN 7
             ELSE 99
           END,
           COALESCE(NULLIF(name, ''), username)`,
        params
    );
}

// Archived leads stay readable. Restore is the only write on an archived lead.
router.use('/:id', async (req, res, next) => {
    if (!['POST', 'PATCH', 'PUT'].includes(req.method) || !/^\d+$/.test(req.params.id)
        || req.path === '/restore') return next();
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    try {
        const found = await pool.query(
            `SELECT archived_at FROM leads WHERE id = $1
              AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
            [req.params.id, businessContext]
        );
        if (found.rows[0]?.archived_at) return res.status(409).json({
            success: false, code: 'lead_archived', error: 'Спочатку відновіть лід з архіву'
        });
        return next();
    } catch (err) {
        return next(err);
    }
});

// POST /api/leads/:id/take — «Беру»: the database picks one owner (services/leadTake.js).
// The loser sees who was first; they already passed the sales page and business checks above.
router.post('/:id/take', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = Number.parseInt(req.params.id, 10);
        if (!Number.isSafeInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний лід' });
        }
        if (!(await ensureAssignableUser(req.user.id, req.user, businessContext))) {
            return res.status(403).json({ success: false, code: 'lead_take_not_allowed', error: 'Ви не можете бути відповідальним за ліди' });
        }
        const outcome = await takeLead(pool, { leadId, userId: req.user.id, businessContext });
        if (outcome.result === TAKE_RESULT.NOT_FOUND) {
            return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        }
        if (outcome.result === TAKE_RESULT.TAKEN_BY_OTHER) {
            return res.status(409).json({
                success: false,
                code: 'lead_already_taken',
                error: takeLoserMessage(outcome),
                ownerId: outcome.ownerId,
                ownerName: outcome.ownerName || null
            });
        }
        res.json({ success: true, result: outcome.result, leadId, ownerId: outcome.ownerId });
    } catch (err) {
        log.error('POST /leads/:id/take error', err);
        res.status(500).json({ success: false, error: 'Не вдалося взяти лід' });
    }
});

// GET /api/leads/assignees — active users that can own leads
router.get('/assignees', async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const result = await queryLeadAssignees(req.user, businessScope);
        res.json({ success: true, users: result.rows });
    } catch (err) {
        log.error('GET /leads/assignees error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження відповідальних' });
    }
});

// GET /api/leads — list all leads with optional filters
router.get('/', shapeRevenueResponse, async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        if (req.query.summary === 'finished') {
            // Reuse the list's archive, business, search and type filters. No card joins.
            if (req.query.lifecycle !== 'finished' || req.query.attention) {
                return res.status(400).json({ success: false, error: 'Некоректний фільтр завершених етапів' });
            }
            const filters = buildLeadListFilters(req.query, businessScope);
            if (filters.error) return res.status(400).json({ success: false, error: filters.error });
            const { rows } = await pool.query(
                `SELECT l.pipeline_stage, COUNT(*)::int AS total
                 FROM leads l
                 ${filters.where}
                 GROUP BY l.pipeline_stage`,
                filters.params
            );
            const finishedCounts = Object.fromEntries(LEAD_FINISHED_STAGES.map(stage => [stage, 0]));
            for (const row of rows) {
                if (LEAD_FINISHED_STAGES.includes(row.pipeline_stage)) finishedCounts[row.pipeline_stage] = row.total;
            }
            return res.json({ success: true, finishedCounts });
        }
        const result = await fetchLeadList({ businessScope, query: req.query });
        if (result.error) {
            return res.status(400).json({ success: false, error: result.error });
        }
        res.json({ success: true, leads: result.leads, pagination: result.pagination });
    } catch (err) {
        log.error('GET /leads error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження лідів' });
    }
});

// GET /api/leads/hot — leads that need attention (24h+ since creation, still 'new')
router.get('/hot', shapeRevenueResponse, async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const params = [];
        const scopeSql = leadScopeCondition(params, businessScope, 'l');
        const result = await pool.query(`
            SELECT l.*, u.name AS assigned_name, p.label AS program_name,
                   EXTRACT(EPOCH FROM (NOW() - l.created_at)) / 3600 AS hours_waiting,
                   COUNT(*) OVER()::int AS total_count
            FROM leads l
            LEFT JOIN users u ON l.assigned_to = u.id
            LEFT JOIN products p ON l.program_id = p.id
              AND COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
            WHERE COALESCE(l.pipeline_stage, 'new') = 'new'
              AND COALESCE(l.lead_type, 'quality') = 'quality'
              AND ${scopeSql}
              AND NOT ${qaLeadSql('l')}
              AND l.created_at < NOW() - INTERVAL '24 hours'
            ORDER BY l.created_at ASC
            LIMIT 50
        `, params);
        // The list is capped at 50, so the caller needs the real number too.
        const total = result.rows[0]?.total_count || 0;
        const leads = result.rows.map(({ total_count: _total, ...lead }) => lead);
        res.json({ success: true, leads, total });
    } catch (err) {
        log.error('GET /leads/hot error', err);
        res.status(500).json({ success: false, error: 'Помилка' });
    }
});

// L-05 / L-11: conversion of quality leads into bookings for the last 30 days
// and the open "return later" reminders, for the board header.
async function fetchLeadBoardSignals(businessScope, { excludeTest = false } = {}) {
    const conversionParams = [];
    const conversionScopeSql = leadScopeCondition(conversionParams, businessScope, '');
    const returnParams = [LEAD_RETURN_LATER_TYPE, todayKyivDateString()];
    const returnScopeSql = leadScopeCondition(returnParams, businessScope, 'l');
    const testSql = excludeTest ? `AND NOT ${qaLeadSql('')}` : '';
    const returnTestSql = excludeTest ? `AND NOT ${qaLeadSql('l')}` : '';
    const [conversion, returnLater] = await Promise.all([
        pool.query(`
            SELECT COUNT(*)::int AS created,
                   COUNT(*) FILTER (
                       WHERE NULLIF(booking_id::text, '') IS NOT NULL
                          OR booked_at IS NOT NULL
                   )::int AS booked
            FROM leads
            WHERE ${conversionScopeSql}
              AND COALESCE(NULLIF(lead_type, ''), 'quality') = 'quality'
              AND created_at >= NOW() - INTERVAL '30 days'
              ${testSql}
        `, conversionParams),
        pool.query(`
            SELECT COUNT(DISTINCT l.id)::int AS total,
                   COUNT(DISTINCT l.id) FILTER (WHERE li.follow_up_date <= $2::date)::int AS due
            FROM lead_interactions li
            JOIN leads l ON l.id = li.lead_id
            WHERE li.type = $1
              AND li.follow_up_date IS NOT NULL
              AND COALESCE(li.follow_up_done, false) = false
              AND ${returnScopeSql}
              ${returnTestSql}
        `, returnParams)
    ]);
    const created = Number(conversion.rows[0]?.created) || 0;
    const booked = Number(conversion.rows[0]?.booked) || 0;
    return {
        conversion30d: { created, booked, rate: leadConversionRate(created, booked), days: 30 },
        returnLater: {
            total: Number(returnLater.rows[0]?.total) || 0,
            due: Number(returnLater.rows[0]?.due) || 0
        }
    };
}

// GET /api/leads/path-stats — from a new lead to a booking, last 30 days vs the 30 before (read-only counters)
router.get('/path-stats', async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const params = [];
        const scopeSql = leadScopeCondition(params, businessScope, 'l');
        const stats = await loadLeadPathStats(pool, { scopeSql, params });
        res.json({ success: true, businessScope, ...stats });
    } catch (err) {
        log.error('GET /leads/path-stats error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження статистики лідів' });
    }
});

// GET /api/leads/stats — funnel statistics (by status + type + pipeline)
router.get('/stats', async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const { period } = req.query; // today, week, month, all
        let dateFilter = '';
        if (period === 'today') dateFilter = "AND created_at >= CURRENT_DATE";
        else if (period === 'week') dateFilter = "AND created_at >= CURRENT_DATE - INTERVAL '7 days'";
        else if (period === 'month') dateFilter = "AND created_at >= CURRENT_DATE - INTERVAL '30 days'";
        const excludeTest = isTruthyFlag(req.query.exclude_test);
        if (excludeTest) dateFilter += ` AND NOT ${qaLeadSql('')}`;
        const allStatusParams = [];
        const typeParams = [];
        const allStageParams = [];
        const allStatusScopeSql = leadScopeCondition(allStatusParams, businessScope, '');
        const typeScopeSql = leadScopeCondition(typeParams, businessScope, '');
        const allStageScopeSql = leadScopeCondition(allStageParams, businessScope, '');

        // Preserve the sales predicate verbatim: blank lead_type is not a sale here.
        const salesCountSql = "COUNT(*) FILTER (WHERE COALESCE(lead_type, 'quality') = 'quality') AS sales_count";
        const [byStatusAll, byType, byStageAll] = await Promise.all([
            pool.query(`SELECT ${LEAD_STATUS_FROM_STAGE_SQL} AS status, COUNT(*) AS count, ${salesCountSql}
                        FROM leads WHERE ${allStatusScopeSql} ${dateFilter}
                        GROUP BY ${LEAD_STATUS_FROM_STAGE_SQL}`, allStatusParams),
            pool.query(`SELECT COALESCE(NULLIF(lead_type, ''), 'quality') AS lead_type, COUNT(*) AS count, COUNT(*) FILTER (WHERE lead_type_unrated AND COALESCE(NULLIF(pipeline_stage, ''), 'new') IN ${LEAD_OPEN_STAGES_SQL}) AS unrated_open FROM leads WHERE ${typeScopeSql} ${dateFilter} GROUP BY COALESCE(NULLIF(lead_type, ''), 'quality')`, typeParams),
            pool.query(`SELECT COALESCE(NULLIF(pipeline_stage, ''), 'new') AS pipeline_stage, COUNT(*) AS count, ${salesCountSql}
                        FROM leads WHERE ${allStageScopeSql} ${dateFilter}
                        GROUP BY COALESCE(NULLIF(pipeline_stage, ''), 'new')`, allStageParams),
        ]);
        const boardSignals = await fetchLeadBoardSignals(businessScope, { excludeTest });

        const allStats = emptyStatusStats();
        for (const r of byStatusAll.rows) allStats[r.status] = parseInt(r.count, 10) || 0;
        const allTotal = Object.values(allStats).reduce((s, v) => s + v, 0);

        const typeStats = emptyLeadTypeStats();
        for (const r of byType.rows) {
            const type = VALID_LEAD_TYPES.has(r.lead_type) ? r.lead_type : SALES_LEAD_TYPE;
            typeStats[type] = parseInt(r.count, 10) || 0;
        }

        const allStageStats = emptyStageStats();
        for (const r of byStageAll.rows) {
            const stage = VALID_PIPELINE_STAGES.has(r.pipeline_stage) ? r.pipeline_stage : 'new';
            allStageStats[stage] = parseInt(r.count, 10) || 0;
        }

        const salesStats = emptyStatusStats();
        for (const r of byStatusAll.rows) {
            const count = parseInt(r.sales_count, 10);
            if (count > 0) salesStats[r.status] = count;
        }
        const salesTotal = Object.values(salesStats).reduce((s, v) => s + v, 0);

        const salesStageStats = emptyStageStats();
        for (const r of byStageAll.rows) {
            const count = parseInt(r.sales_count, 10);
            if (!count) continue;
            const stage = VALID_PIPELINE_STAGES.has(r.pipeline_stage) ? r.pipeline_stage : 'new';
            salesStageStats[stage] = count;
        }

        const operationalQueueStats = Object.fromEntries(NON_SALES_LEAD_TYPES.map(type => [type, typeStats[type] || 0]));

        res.json({
            success: true,
            stats: salesStats,
            typeStats,
            stageStats: salesStageStats,
            total: salesTotal,
            salesStats,
            salesStageStats,
            salesTotal,
            classificationStats: typeStats,
            operationalQueueStats,
            allStats,
            allStageStats,
            allTotal,
            // L-05: "Активні" counts only open stages; one honest conversion number.
            salesOpenTotal: leadOpenStageTotal(salesStageStats),
            // EG-L10: part of salesOpenTotal that nobody has rated yet.
            unratedOpenTotal: parseInt(byType.rows.find(r => r.lead_type === SALES_LEAD_TYPE)?.unrated_open, 10) || 0,
            conversion30d: boardSignals.conversion30d,
            returnLater: boardSignals.returnLater,
            meta: {
                salesLeadType: SALES_LEAD_TYPE,
                excludedLeadTypes: NON_SALES_LEAD_TYPES,
                openStages: LEAD_OPEN_STAGES,
                finishedStages: LEAD_FINISHED_STAGES,
                testLeadsExcluded: excludeTest
            }
        });
    } catch (err) {
        log.error('GET /leads/stats error', err);
        res.status(500).json({ success: false, error: 'Помилка' });
    }
});

// POST /api/leads/bulk — change the owner or the "return later" reminder of
// several leads at once (L-06, L-11). Stage moves stay on PATCH /:id/stage so
// every move keeps its transition rules, version check and side effects.
const LEAD_BULK_ACTIONS = new Set(['assign', 'return_later', 'clear_return_later']);
router.post('/bulk', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const ids = normalizeLeadBulkIds(req.body?.ids);
        if (!ids.length) {
            return res.status(400).json({ success: false, code: 'lead_bulk_ids_required', error: 'Оберіть хоча б один лід' });
        }
        if (ids.length > LEAD_BULK_MAX_IDS) {
            return res.status(400).json({ success: false, code: 'lead_bulk_too_many', error: `За раз можна змінити до ${LEAD_BULK_MAX_IDS} лідів` });
        }
        const action = cleanText(req.body?.action);
        if (!LEAD_BULK_ACTIONS.has(action)) {
            return res.status(400).json({ success: false, code: 'lead_bulk_action_invalid', error: 'Невідома дія' });
        }

        if (action === 'assign') {
            const rawAssignee = req.body?.assigned_to ?? req.body?.assignedTo ?? null;
            let assigneeId = null;
            let assigneeName = null;
            if (rawAssignee !== null && rawAssignee !== '' && Number(rawAssignee) !== 0) {
                assigneeId = Number(rawAssignee);
                if (!Number.isSafeInteger(assigneeId) || assigneeId <= 0) {
                    return res.status(400).json({ success: false, code: 'lead_bulk_assignee_invalid', error: 'Оберіть відповідального зі списку' });
                }
                const assignee = await queryLeadAssignees(req.user, resolveBusinessScope(req), { ids: [assigneeId] });
                if (!assignee.rows.length) {
                    return res.status(400).json({ success: false, code: 'lead_bulk_assignee_invalid', error: 'Оберіть відповідального зі списку' });
                }
                assigneeName = assignee.rows[0].name || assignee.rows[0].username || null;
            }
            const result = await pool.query(
                `UPDATE leads
                 SET assigned_to = $1,
                     updated_at = NOW()
                 WHERE id = ANY($2::int[])
                   AND archived_at IS NULL
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
                 RETURNING id, assigned_to, updated_at`,
                [assigneeId, ids, businessContext]
            );
            return res.json({
                success: true,
                action,
                requested: ids.length,
                updated: result.rowCount,
                leads: result.rows.map(row => ({ ...row, assigned_name: assigneeId ? assigneeName : null }))
            });
        }

        const returnDate = action === 'return_later' ? normalizeIsoDate(req.body?.date ?? req.body?.return_at) : null;
        if (action === 'return_later' && (!returnDate || returnDate < todayKyivDateString())) {
            return res.status(400).json({ success: false, code: 'lead_bulk_date_invalid', error: 'Оберіть дату нагадування, не раніше сьогодні' });
        }
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const scoped = await client.query(
                `SELECT id
                 FROM leads
                 WHERE id = ANY($1::int[])
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                   AND archived_at IS NULL
                 ORDER BY id
                 FOR UPDATE`,
                [ids, businessContext]
            );
            const scopedIds = scoped.rows.map(row => Number(row.id));
            if (scopedIds.length) {
                await client.query(
                    `UPDATE lead_interactions
                     SET follow_up_done = true,
                         details = COALESCE(details, '{}'::jsonb) || jsonb_build_object(
                             'reminderOutcome', $3::text, 'reminderClosedAt', NOW())
                     WHERE lead_id = ANY($1::int[])
                       AND type = $2
                       AND COALESCE(follow_up_done, false) = false`,
                    [scopedIds, LEAD_RETURN_LATER_TYPE, action === 'return_later' ? 'rescheduled' : 'cancelled']
                );
            }
            if (action === 'return_later' && scopedIds.length) {
                await client.query(
                    `INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, follow_up_date, follow_up_done, created_at)
                     SELECT lead_id, $2, $3, 'Повернути пізніше', $4::jsonb, $5::date, false, NOW()
                     FROM unnest($1::int[]) AS lead_id`,
                    [scopedIds, req.user?.id || null, LEAD_RETURN_LATER_TYPE, JSON.stringify({ source: 'leads.bulk' }), returnDate]
                );
            }
            await client.query('COMMIT');
            return res.json({
                success: true,
                action,
                requested: ids.length,
                updated: scopedIds.length,
                returnAt: returnDate,
                leads: scopedIds.map(id => ({ id, return_at: returnDate }))
            });
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    } catch (err) {
        log.error('POST /leads/bulk error', { error: err.message, code: err.code });
        res.status(500).json({ success: false, error: 'Не вдалося змінити ліди' });
    }
});

// POST /api/leads — create new lead
router.post('/', shapeRevenueResponse, async (req, res) => {
    let client = null;
    let transactionStarted = false;
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const { client_name, phone, telegram_id, instagram, source, program_id, event_date, children_count, child_age, notes, assigned_to, celebrants, pipeline_stage, lost_reason } = req.body;
        const requestedCreateCustomerId = req.body?.customerId ?? req.body?.customer_id;
        const hasRequestedCreateCustomer = requestedCreateCustomerId !== undefined && requestedCreateCustomerId !== null && String(requestedCreateCustomerId).trim() !== '';
        const createCustomerId = hasRequestedCreateCustomer && ['number', 'string'].includes(typeof requestedCreateCustomerId)
            && /^[1-9]\d*$/.test(String(requestedCreateCustomerId)) ? Number(requestedCreateCustomerId) : null;
        if (hasRequestedCreateCustomer && (!Number.isSafeInteger(createCustomerId) || createCustomerId <= 0)) {
            return res.status(400).json({ success: false, error: 'customerId має бути додатним числом' });
        }
        if (!client_name) {
            return res.status(400).json({ success: false, error: "Ім'я клієнта обов'язкове" });
        }
        const assignedTo = parseOptionalPositiveInt(assigned_to, 'assigned_to');
        if (assignedTo.error) {
            return res.status(400).json({ success: false, error: assignedTo.error });
        }
        if (assignedTo.provided && !(await ensureAssignableUser(assignedTo.value, req.user, businessContext))) {
            return res.status(400).json({ success: false, error: 'Відповідального не знайдено або він неактивний' });
        }
        const createStageStatus = pipeline_stage !== undefined
            ? normalizeLeadPatchStageStatus({ pipelineStage: pipeline_stage, status: undefined })
            : { stageProvided: false };
        if (createStageStatus.error) {
            return res.status(400).json({ success: false, error: createStageStatus.error });
        }
        if (createStageStatus.stage === 'lost' && !cleanText(lost_reason)) {
            return res.status(400).json({ success: false, error: 'Для етапу lost потрібна причина втрати' });
        }
        const eventPreferenceInput = normalizeLeadEventPreferenceInput(req.body);
        if (eventPreferenceInput.error) {
            return res.status(400).json({ success: false, error: eventPreferenceInput.error });
        }
        const eventPreference = eventPreferenceInput.preference;
        const effectiveEventDate = eventPreference ? eventPreference.preferredDate : (event_date || null);
        const effectiveChildrenCount = eventPreference
            ? (eventPreference.childrenCount || null)
            : (children_count || null);
        const leadNotes = eventPreferenceInput.provided ? stripLeadGuestSummaryNote(notes) : (notes || null);
        let normalizedCelebrants;
        try {
            normalizedCelebrants = normalizeCelebrants(normalizeLeadChildEdits(parseJsonArray(celebrants)));
        } catch (err) {
            return res.status(400).json({ success: false, error: err.message });
        }
        let lead;
        let dealCustomerLink = null;
        let stageTransition = null;
        let requestedCustomer = null;
        client = await pool.connect();
        await client.query('BEGIN');
        transactionStarted = true;
        await assertScopedLeadReference(client, 'products', program_id || null, businessContext);
        if (createCustomerId) {
            const existingCustomer = await client.query(
                `SELECT * FROM customers WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2 AND archived_at IS NULL FOR UPDATE`,
                [createCustomerId, businessContext]
            );
            if (!existingCustomer.rows.length) {
                await client.query('ROLLBACK');
                transactionStarted = false;
                return res.status(404).json({ success: false, error: 'Клієнта не знайдено' });
            }
            requestedCustomer = existingCustomer.rows[0];
        }
        const result = await client.query(`
            INSERT INTO leads (business_context, client_name, phone, telegram_id, instagram, source, program_id, event_date, children_count, child_age, notes, assigned_to, celebrants)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
            RETURNING *
        `, [businessContext, client_name, phone || null, telegram_id || null, instagram || null, source || null,
            program_id || null, effectiveEventDate,
            effectiveChildrenCount, normalizedCelebrants[0]?.age ?? child_age ?? null, leadNotes,
            assignedTo.provided ? assignedTo.value : null,
            JSON.stringify(normalizedCelebrants)]);

        lead = result.rows[0];
        await recordChildChange(client, lead.id, req.user?.id, [], normalizedCelebrants);
        if (eventPreferenceInput.provided) {
            const savedPreference = await saveLeadEventPreference(client, {
                leadId: lead.id,
                businessContext,
                preference: eventPreference
            });
            lead.event_preference = savedPreference;
            lead.eventPreference = savedPreference;
        }
        if (createStageStatus.stageProvided) {
            stageTransition = await transitionLeadStage(client, {
                leadId: lead.id,
                businessContext,
                targetStage: createStageStatus.stage,
                lostReason: lost_reason,
                userId: req.user?.id,
                source: 'leads.post'
            });
            lead = {
                ...stageTransition.updatedLead,
                event_preference: lead.event_preference,
                eventPreference: lead.eventPreference
            };
            if (CUSTOMER_CARD_PIPELINE_STAGES.has(stageTransition.newStage)) {
                if (requestedCustomer) {
                    const choices = await leadCustomerChoices(client, lead, businessContext, {}, req.user);
                    const cardLead = leadForCard(lead, choices, requestedCustomer.id);
                    const linkNotes = appendUniqueLeadCustomerNote(requestedCustomer.notes, buildLeadCustomerNotes(lead), lead.id);
                    const updatedCustomer = await client.query(
                        `UPDATE customers
                         SET lead_id = CASE WHEN lead_id IS NULL OR lead_id = $1 THEN $1 ELSE lead_id END,
                             phone = COALESCE(NULLIF(phone, ''), $2),
                             instagram = COALESCE(NULLIF(instagram, ''), $3),
                             source = COALESCE(NULLIF(source, ''), $4),
                             child_name = COALESCE(NULLIF(child_name, ''), $5),
                             notes = $6,
                             social_identities = $7::jsonb,
                             updated_at = NOW()
                         WHERE id = $8
                           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $9
                         RETURNING *`,
                        [
                            lead.id,
                            cleanText(cardLead.phone),
                            normalizeInstagram(cardLead.instagram) || null,
                            leadCustomerSource(lead),
                            leadCustomerChildName(lead),
                            linkNotes,
                            JSON.stringify(mergeLeadSocialIdentities(requestedCustomer.social_identities, cardLead)),
                            requestedCustomer.id,
                            businessContext
                        ]
                    );
                    let customer = updatedCustomer.rows[0] || requestedCustomer;
                    await linkLeadCustomer(client, {
                        businessContext,
                        leadId: lead.id,
                        customerId: customer.id,
                        linkType: 'deal_customer',
                        source: 'leads.post_requested_customer',
                        userId: req.user?.id,
                        metadata: { requestedCustomerId: customer.id }
                    });
                    const childSync = await syncLeadCelebrantsToCustomerChildren(client, lead, customer, businessContext);
                    customer = childSync.customer || customer;
                    dealCustomerLink = { customer, mode: 'linked_existing' };
                } else {
                    dealCustomerLink = await ensureDealCustomerForLead(client, lead, businessContext, {
                        user: req.user,
                        userId: req.user?.id,
                        source: 'leads.post',
                        linkType: 'deal_customer'
                    });
                }
            }
        }
        await client.query('COMMIT');
        transactionStarted = false;

        const newStage = lead.pipeline_stage || createStageStatus.stage || 'new';
        const leadQa = require('../services/leadQaScope').inLeadQa();
        if (!leadQa && stageTransition?.enteredDepositStage) {
            onDepositReceived(lead, req.user, {
                businessContext,
                oldStage: stageTransition.oldStage || null,
                newStage,
                enteredDepositStage: true
            }).catch(e =>
                log.error('onDepositReceived error (non-blocking)', e)
            );
        }
        if (!leadQa && shouldAddLeadToMailing(lead, newStage)) {
            addToMailingIfNeeded(lead).catch(e =>
                log.error('addToMailing error (non-blocking)', e)
            );
        }

        // X-13: no client name or phone in logs, only the lead id and its source.
        log.info('Lead created', { leadId: lead.id, source: lead.source || null });
        const responseLead = attachLeadEventPreference(lead);
        if (dealCustomerLink?.customer?.id) {
            responseLead.customer_id = dealCustomerLink.customer.id;
            responseLead.customerId = dealCustomerLink.customer.id;
        }
        const response = { success: true, lead: responseLead };
        addDealCardResponse(response, dealCustomerLink);
        res.json(response);
    } catch (err) {
        if (transactionStarted && client) await client.query('ROLLBACK').catch(() => {});
        if (err instanceof LeadStageTransitionError || err?.name === 'LeadReferenceIntegrityError') {
            return res.status(err.statusCode || 400).json({ success: false, error: err.message, code: err.code });
        }
        log.error('POST /leads error', err);
        res.status(500).json({ success: false, error: 'Помилка створення ліду' });
    } finally {
        if (client) client.release();
    }
});

// PATCH /api/leads/:id/stage - narrow Kanban stage move path
router.patch('/:id/stage', shapeRevenueResponse, async (req, res) => {
    let businessContext = null;
    let leadId = null;
    try {
        businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        leadId = parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда' });
        }
        const stageStatus = normalizeLeadPatchStageStatus({
            pipelineStage: req.body?.pipeline_stage,
            status: undefined
        });
        if (!stageStatus.stageProvided || stageStatus.error) {
            return res.status(400).json({ success: false, error: stageStatus.error || 'Некоректний pipeline_stage' });
        }
        const clientUpdatedAt = leadPatchVersionFromBody(req.body);
        if (!clientUpdatedAt || timestampMillis(clientUpdatedAt) === null) {
            return res.status(400).json({
                success: false,
                code: 'lead_version_required',
                error: 'Не вдалося перевірити актуальність ліда. Оновіть дошку й спробуйте ще раз.'
            });
        }

        const kanbanOrderIds = normalizeKanbanOrder(req.body?.kanban_order, leadId);
        let updatedLead;
        let previousLead;
        let stageTransition = null;

        await withLeadPatchGuardedTransaction(async client => {
            const previousResult = await client.query(
                `SELECT id, pipeline_stage, status, updated_at
                 FROM leads
                 WHERE id = $1
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                 FOR UPDATE`,
                [leadId, businessContext]
            );
            if (previousResult.rows.length === 0) {
                const notFound = new Error('Lead not found');
                notFound.statusCode = 404;
                throw notFound;
            }
            previousLead = previousResult.rows[0];
            if (!leadVersionMatches(previousLead.updated_at, clientUpdatedAt)) {
                throw makeLeadVersionConflictError(previousLead);
            }

            stageTransition = await transitionLeadStage(client, {
                leadId,
                businessContext,
                targetStage: stageStatus.stage,
                lostReason: req.body?.lost_reason,
                userId: req.user?.id,
                source: 'leads.stage_patch'
            });
            updatedLead = stageTransition.updatedLead;
        });

        let dealCustomerLink = null;
        const warnings = [];
        const newStatus = updatedLead.status;
        const newStage = updatedLead.pipeline_stage || stageStatus.stage || 'new';
        const postCommitContext = { leadId, businessContext };
        if (CUSTOMER_CARD_PIPELINE_STAGES.has(newStage)) {
            dealCustomerLink = await runPostCommitLeadStep('customer sync', client => ensureDealCustomerForLead(client, updatedLead, businessContext, {
                user: req.user, postCommit: true,
                userId: req.user?.id,
                source: 'leads.stage_patch',
                linkType: 'deal_customer'
            }), { mode: 'customer_changed' }, postCommitContext);
        }

        if (kanbanOrderIds.length) {
            const orderSyncResult = await runPostCommitLeadStep('kanban order sync', async client => {
                await persistLeadKanbanOrder(client, {
                    businessContext,
                    stage: newStage,
                    orderedLeadIds: kanbanOrderIds
                });
                const refreshedLead = await client.query(
                    `SELECT * FROM leads
                      WHERE id = $1
                        AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                      LIMIT 1`,
                    [leadId, businessContext]
                );
                updatedLead = refreshedLead.rows[0] || updatedLead;
                return null;
            }, { warning: kanbanOrderNotSavedWarning() }, postCommitContext);
            if (orderSyncResult?.warning) warnings.push(orderSyncResult.warning);
        }

        if (updatedLead.booking_id && dealCustomerLink?.customer?.id &&
            (CUSTOMER_CARD_PIPELINE_STAGES.has(newStage) || ['completed', 'booked'].includes(newStatus))) {
            // X-05: link row and customers.lead_id are written in one transaction.
            await runPostCommitLeadStep('booking customer sync', client => syncLeadBookingCustomer(client, updatedLead, businessContext, {
                expectedCustomerId: dealCustomerLink.customer.id,
                userId: req.user?.id
            }), null, postCommitContext);
        }

        if (stageTransition?.enteredDepositStage) {
            onDepositReceived(updatedLead, req.user, {
                businessContext,
                oldStage: stageTransition?.oldStage || null,
                newStage,
                enteredDepositStage: stageTransition?.oldStage !== 'deposit_received'
                    && stageTransition?.newStage === 'deposit_received'
            }).catch(e =>
                log.error('onDepositReceived error (non-blocking)', e)
            );
        }
        if (shouldAddLeadToMailing(updatedLead, newStage)) {
            addToMailingIfNeeded(updatedLead).catch(e =>
                log.error('addToMailing error (non-blocking)', e)
            );
        }

        const response = { success: true, lead: attachLeadEventPreference(updatedLead) };
        addDealCardResponse(response, dealCustomerLink);
        if (warnings.length) response.warnings = warnings;
        res.json(response);
    } catch (err) {
        if (err?.statusCode === 404 && !(err instanceof LeadStageTransitionError || err?.name === 'LeadReferenceIntegrityError')) {
            return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        }
        if (err?.code === 'lead_version_conflict') {
            log.warn('PATCH /leads/:id/stage optimistic conflict', {
                leadId,
                businessContext,
                requestId: requestIdFromHttp(req, res),
                currentStage: err.currentLead?.pipeline_stage || null,
                currentUpdatedAt: err.currentLead?.updated_at || null
            });
            return res.status(409).json(leadVersionConflictPayload(err, req, res));
        }
        if (err instanceof LeadStageTransitionError || err?.name === 'LeadReferenceIntegrityError') {
            return res.status(err.statusCode || 400).json({ success: false, error: err.message, code: err.code });
        }
        const mappedError = mapLeadPatchError(err, req, res);
        if (mappedError) {
            log.warn('PATCH /leads/:id/stage retryable write conflict', {
                leadId,
                businessContext,
                error: err.message,
                code: err.code,
                constraint: err.constraint,
                requestId: mappedError.payload.requestId || null
            });
            return res.status(mappedError.status).json(mappedError.payload);
        }
        log.error('PATCH /leads/:id/stage error', err);
        res.status(500).json({ success: false, error: 'Помилка оновлення етапу' });
    }
});

// PATCH /api/leads/:id — update lead
router.patch('/:id', requireRevenueForExplicitFields('potential_value', 'potentialValue'), shapeRevenueResponse, async (req, res) => {
    let businessContext = null;
    let leadId = null;
    try {
        businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        leadId = parseInt(req.params.id, 10);
        const { status, notes, assigned_to, last_contact_at, booking_id, lost_reason, client_name, phone, instagram, source, source_channel, event_date, children_count, child_age, celebrants, program_id, pipeline_stage, milestone_tags, lead_type, quality_category, potential_value } = req.body;
        const kanbanOrderIds = normalizeKanbanOrder(req.body?.kanban_order, leadId);
        const collaborationTaskHandled = [
            req.body?.collaboration_task_created,
            req.body?.collaborationTaskCreated,
            req.body?.skip_collaboration_task_auto_create,
            req.body?.skipCollaborationTaskAutoCreate
        ].some(truthyWebhookValue);
        const updates = [];
        const params = [];
        const assignedTo = parseOptionalPositiveInt(assigned_to, 'assigned_to');
        const potentialValue = parseOptionalNonNegativeInt(potential_value, 'potential_value');
        const eventPreferenceInput = normalizeLeadEventPreferenceInput(req.body);
        const leadTypePatch = lead_type !== undefined ? normalizeLeadType(lead_type) : { value: undefined };
        const leadTypeRule = leadTypePatch.value ? leadTypeWorkflowRule(leadTypePatch.value) : null;
        const stageStatus = normalizeLeadPatchStageStatus({
            pipelineStage: leadTypeRule?.pipelineStage || pipeline_stage,
            status: leadTypeRule?.pipelineStage ? undefined : status
        });

        if (assignedTo.error) {
            return res.status(400).json({ success: false, error: assignedTo.error });
        }
        if (potentialValue.error) {
            return res.status(400).json({ success: false, error: potentialValue.error });
        }
        if (eventPreferenceInput.error) {
            return res.status(400).json({ success: false, error: eventPreferenceInput.error });
        }
        if (leadTypePatch.error) {
            return res.status(400).json({ success: false, error: leadTypePatch.error });
        }
        if (stageStatus.error) {
            return res.status(400).json({ success: false, error: stageStatus.error });
        }
        if (assignedTo.provided && !(await ensureAssignableUser(assignedTo.value, req.user, businessContext))) {
            return res.status(400).json({ success: false, error: 'Відповідального не знайдено або він неактивний' });
        }

        if (notes !== undefined) {
            params.push(eventPreferenceInput.provided ? stripLeadGuestSummaryNote(notes) : notes);
            updates.push(`notes = $${params.length}`);
        }
        if (assignedTo.provided) { params.push(assignedTo.value); updates.push(`assigned_to = $${params.length}`); }
        if (booking_id !== undefined) { params.push(booking_id); updates.push(`booking_id = $${params.length}`); }
        if (lost_reason !== undefined) { params.push(lost_reason); updates.push(`lost_reason = $${params.length}`); }
        else if (leadTypeRule?.lostReason) { params.push(leadTypeRule.lostReason); updates.push(`lost_reason = $${params.length}`); }
        if (client_name !== undefined) { params.push(client_name); updates.push(`client_name = $${params.length}`); }
        if (phone !== undefined) { params.push(phone); updates.push(`phone = $${params.length}`); }
        if (instagram !== undefined) { params.push(instagram); updates.push(`instagram = $${params.length}`); }
        if (source !== undefined) { params.push(source); updates.push(`source = $${params.length}`); }
        if (event_date !== undefined) {
            params.push(event_date || null);
            updates.push(`event_date = $${params.length}`);
        } else if (eventPreferenceInput.provided && eventPreferenceInput.preference) {
            params.push(eventPreferenceInput.preference.preferredDate);
            updates.push(`event_date = $${params.length}`);
        } else if (eventPreferenceInput.provided && eventPreferenceInput.preference === null) {
            params.push(null);
            updates.push(`event_date = $${params.length}`);
        }
        if (children_count !== undefined) {
            params.push(children_count);
            updates.push(`children_count = $${params.length}`);
        } else if (eventPreferenceInput.provided && eventPreferenceInput.preference) {
            params.push(eventPreferenceInput.preference.childrenCount || null);
            updates.push(`children_count = $${params.length}`);
        } else if (eventPreferenceInput.provided && eventPreferenceInput.preference === null) {
            params.push(null);
            updates.push(`children_count = $${params.length}`);
        }
        let childEdits;
        if (celebrants !== undefined) {
            try {
                childEdits = normalizeCelebrants(normalizeLeadChildEdits(parseJsonArray(celebrants)));
            } catch (err) {
                return res.status(400).json({ success: false, error: err.message });
            }
            params.push(JSON.stringify(childEdits));
            updates.push(`celebrants = $${params.length}::jsonb`);
        }
        if (childEdits || child_age !== undefined) {
            params.push(childEdits ? childEdits[0]?.age ?? null : child_age);
            updates.push(`child_age = $${params.length}`);
        }
        if (program_id !== undefined) { params.push(program_id || null); updates.push(`program_id = $${params.length}`); }
        if (milestone_tags !== undefined) { params.push(milestone_tags); updates.push(`milestone_tags = $${params.length}`); }
        if (lead_type !== undefined) { params.push(leadTypePatch.value); updates.push(`lead_type = $${params.length}`); }
        if (quality_category !== undefined) { params.push(quality_category || null); updates.push(`quality_category = $${params.length}`); }
        if (source_channel !== undefined) { params.push(source_channel || null); updates.push(`source_channel = $${params.length}`); }
        if (potentialValue.provided) { params.push(potentialValue.value); updates.push(`potential_value = $${params.length}`); }
        const nextActionPatch = parseLeadNextActionPatch(req.body);
        if (nextActionPatch.error) {
            return res.status(400).json({ success: false, error: nextActionPatch.error });
        }
        if (nextActionPatch.textProvided) { params.push(nextActionPatch.text); updates.push(`next_action = $${params.length}`); }
        if (nextActionPatch.atProvided) { params.push(nextActionPatch.at); updates.push(`next_action_at = $${params.length}`); }
        if (last_contact_at) {
            params.push(last_contact_at);
            updates.push(`last_contact_at = $${params.length}`);
        }

        if (updates.length === 0 && !stageStatus.stageProvided) {
            return res.status(400).json({ success: false, error: 'Немає полів для оновлення' });
        }

        // EG-L10: any explicit rating ends "not rated yet"; there is no way back.
        if (lead_type !== undefined) updates.push('lead_type_unrated = false');
        if (updates.length > 0) {
            params.push(leadId);
            params.push(businessContext);
        }
        let updatedLead;
        let dealCustomerLink = null;
        let stageTransition = null;
        let savedEventPreference = undefined;
        const effectivePipelineStage = stageStatus.stageProvided ? stageStatus.stage : undefined;
        const shouldEnsureCustomerCard = CUSTOMER_CARD_PIPELINE_STAGES.has(effectivePipelineStage);
        const shouldSyncLinkedCustomerChildren = celebrants !== undefined && !shouldEnsureCustomerCard;
        const shouldPersistEventPreference = eventPreferenceInput.provided;
        const shouldLockRelatedRecords = program_id !== undefined || booking_id !== undefined;
        const updateClient = shouldEnsureCustomerCard || shouldSyncLinkedCustomerChildren || stageStatus.stageProvided || kanbanOrderIds.length || shouldPersistEventPreference || shouldLockRelatedRecords ? await pool.connect() : null;
        try {
            if (updateClient) {
                await updateClient.query('BEGIN');
                await applyLeadPatchTransactionGuards(updateClient);
            }
            const queryable = updateClient || pool;
            let previousChildren;
            if (childEdits) {
                const parent = await queryable.query(
                    `SELECT celebrants FROM leads WHERE id = $1
                       AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2 FOR UPDATE`,
                    [leadId, businessContext]
                );
                previousChildren = normalizeCelebrants(parent.rows[0]?.celebrants);
            }
            if (shouldLockRelatedRecords) {
                const parent = await queryable.query(
                    `SELECT id FROM leads WHERE id = $1
                     AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2 FOR UPDATE`,
                    [leadId, businessContext]
                );
                if (!parent.rows.length) {
                    throw new LeadStageTransitionError('Лід не знайдено', {
                        statusCode: 404, code: 'lead_not_found'
                    });
                }
            }
            if (program_id !== undefined) await assertScopedLeadReference(queryable, 'products', program_id || null, businessContext);
            if (booking_id !== undefined) await assertScopedLeadReference(queryable, 'bookings', booking_id, businessContext);
            if (updates.length > 0) {
                const result = await queryable.query(
                    `UPDATE leads SET ${updates.join(', ')}
                     WHERE id = $${params.length - 1}
                       AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $${params.length}
                     RETURNING *`,
                    params
                );
                if (result.rows.length === 0) {
                    if (updateClient) await updateClient.query('ROLLBACK');
                    return res.status(404).json({ success: false, error: 'Лід не знайдено' });
                }
                updatedLead = result.rows[0];
                if (childEdits) await recordChildChange(queryable, leadId, req.user?.id, previousChildren, childEdits);
            }
            if (shouldPersistEventPreference) {
                savedEventPreference = await saveLeadEventPreference(queryable, {
                    leadId,
                    businessContext,
                    preference: eventPreferenceInput.preference
                });
                if (updatedLead) {
                    updatedLead.event_preference = savedEventPreference;
                    updatedLead.eventPreference = savedEventPreference;
                }
            }
            if (stageStatus.stageProvided) {
                stageTransition = await transitionLeadStage(queryable, {
                    leadId,
                    businessContext,
                    targetStage: stageStatus.stage,
                    lostReason: lost_reason !== undefined ? lost_reason : leadTypeRule?.lostReason,
                    userId: req.user?.id,
                    source: 'leads.patch'
                });
                updatedLead = stageTransition.updatedLead;
                if (shouldPersistEventPreference && updatedLead) {
                    updatedLead.event_preference = savedEventPreference ?? null;
                    updatedLead.eventPreference = savedEventPreference ?? null;
                }
            }
            if (!updatedLead) {
                const currentLead = await queryable.query(
                    `SELECT * FROM leads
                     WHERE id = $1
                       AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                     LIMIT 1`,
                    [leadId, businessContext]
                );
                if (currentLead.rows.length === 0) {
                    if (updateClient) await updateClient.query('ROLLBACK');
                    return res.status(404).json({ success: false, error: 'Лід не знайдено' });
                }
                updatedLead = currentLead.rows[0];
            }
            if (updateClient) await updateClient.query('COMMIT');
        } catch (err) {
            if (updateClient) await updateClient.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            if (updateClient) updateClient.release();
        }

        const postCommitContext = { leadId, businessContext };
        const warnings = [];

        if (shouldEnsureCustomerCard) {
            dealCustomerLink = await runPostCommitLeadStep('customer sync', client => ensureDealCustomerForLead(client, updatedLead, businessContext, {
                user: req.user, postCommit: true,
                userId: req.user?.id,
                source: 'leads.patch',
                linkType: 'deal_customer'
            }), { mode: 'customer_changed' }, postCommitContext);
        } else if (shouldSyncLinkedCustomerChildren) {
            dealCustomerLink = await runPostCommitLeadStep('linked customer children sync', async client => {
                const linkedCustomer = await findDurablyLinkedCustomerForLead(client, updatedLead, businessContext, req.user);
                if (!linkedCustomer) return null;
                const childSync = await syncLeadCelebrantsToCustomerChildren(client, updatedLead, linkedCustomer, businessContext);
                return {
                    mode: 'synced_existing_children',
                    customer: childSync.customer || linkedCustomer,
                    link: null,
                    children: childSync.children
                };
            }, null, postCommitContext);
        }

        if (kanbanOrderIds.length) {
            const orderSyncResult = await runPostCommitLeadStep('kanban order sync', async client => {
                await persistLeadKanbanOrder(client, {
                    businessContext,
                    stage: updatedLead.pipeline_stage || effectivePipelineStage || 'new',
                    orderedLeadIds: kanbanOrderIds
                });
                const refreshedLead = await client.query(
                    `SELECT * FROM leads
                      WHERE id = $1
                        AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                      LIMIT 1`,
                    [leadId, businessContext]
                );
                updatedLead = refreshedLead.rows[0] || updatedLead;
                return null;
            }, { warning: kanbanOrderNotSavedWarning() }, postCommitContext);
            if (orderSyncResult?.warning) warnings.push(orderSyncResult.warning);
        }

        // v33.8.0 Integration 8: Lead → Customer source link
        const newStatus = updatedLead.status;
        const newStage = updatedLead.pipeline_stage || effectivePipelineStage || 'new';
        if (updatedLead.booking_id && dealCustomerLink?.customer?.id &&
            (CUSTOMER_CARD_PIPELINE_STAGES.has(newStage) || ['completed', 'booked'].includes(newStatus))) {
            // X-05: link row and customers.lead_id are written in one transaction.
            await runPostCommitLeadStep('booking customer sync', client => syncLeadBookingCustomer(client, updatedLead, businessContext, {
                expectedCustomerId: dealCustomerLink.customer.id,
                userId: req.user?.id
            }), null, postCommitContext);
        }

        // v29.1: Pipeline stage hooks (fire-and-forget)
        if (stageTransition?.enteredDepositStage) {
            onDepositReceived(updatedLead, req.user, {
                businessContext,
                oldStage: stageTransition?.oldStage || null,
                newStage,
                enteredDepositStage: stageTransition?.oldStage !== 'deposit_received'
                    && stageTransition?.newStage === 'deposit_received'
            }).catch(e =>
                log.error('onDepositReceived error (non-blocking)', e)
            );
        }
        if (leadTypePatch.value === 'collaboration' && !collaborationTaskHandled) {
            onCollaborationLead(updatedLead, req.user).catch(e =>
                log.error('onCollaborationLead error (non-blocking)', e)
            );
        }
        // v29.1: Auto-add to mailing on informational/lost, but never for spam.
        if (shouldAddLeadToMailing(updatedLead, newStage)) {
            addToMailingIfNeeded(updatedLead).catch(e =>
                log.error('addToMailing error (non-blocking)', e)
            );
        }
        const response = { success: true, lead: updatedLead };
        addDealCardResponse(response, dealCustomerLink);
        if (warnings.length) response.warnings = warnings;
        res.json(response);
    } catch (err) {
        if (err instanceof LeadStageTransitionError || err?.name === 'LeadReferenceIntegrityError') {
            return res.status(err.statusCode || 400).json({ success: false, error: err.message, code: err.code });
        }
        const mappedError = mapLeadPatchError(err, req, res);
        if (mappedError) {
            log.warn('PATCH /leads/:id retryable write conflict', {
                leadId,
                businessContext,
                error: err.message,
                code: err.code,
                constraint: err.constraint,
                requestId: mappedError.payload.requestId || null
            });
            return res.status(mappedError.status).json(mappedError.payload);
        }
        log.error('PATCH /leads/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка оновлення' });
    }
});

// POST /api/leads/:id/collaboration-task — atomic collaboration handoff
router.post('/:id/collaboration-task', shapeRevenueResponse, async (req, res) => {
    const client = await pool.connect();
    let transactionStarted = false;
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда' });
        }

        const ownerId = parseOptionalPositiveInt(req.body?.ownerUserId ?? req.body?.owner_user_id, 'ownerUserId');
        if (ownerId.error) {
            return res.status(400).json({ success: false, error: ownerId.error });
        }
        if (!ownerId.provided || !ownerId.value) {
            return res.status(400).json({ success: false, error: 'Оберіть відповідального для задачі співпраці' });
        }

        const operationKey = String(req.body?.idempotencyKey || '').trim();
        if (operationKey && !/^[a-zA-Z0-9_-]{12,120}$/.test(operationKey)) {
            return res.status(400).json({ success: false, error: 'Некоректний ключ створення задачі' });
        }
        const actorId = Number(req.user?.id);
        const requestHash = operationKey && crypto.createHash('sha256').update(JSON.stringify([
            ownerId.value, cleanText(req.body.title), cleanText(req.body.description), cleanText(req.body.comment),
            cleanText(req.body.date), cleanText(req.body.deadline), normalizeCollaborationTaskPriority(req.body.priority)
        ])).digest('hex');
        const afterCommit = [];
        await client.query('BEGIN');
        transactionStarted = true;

        const leadResult = await client.query(
            `SELECT *
             FROM leads
             WHERE id = $1
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             FOR UPDATE`,
            [leadId, businessContext]
        );
        if (leadResult.rows.length === 0) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        }

        const oldLead = leadResult.rows[0];
        const owner = await getAssignableTaskOwner(ownerId.value, { actor: req.user, pool: client, businessContext });
        const taskPayload = buildCollaborationTaskPayload(oldLead, req.body, owner, req.user, businessContext);
        if (taskPayload.error) {
            await client.query('ROLLBACK');
            transactionStarted = false;
            return res.status(400).json({ success: false, error: taskPayload.error });
        }

        if (operationKey) {
            // The lead row lock serializes original submissions and retries.
            const { rows: [existing] } = await client.query(
                `SELECT * FROM tasks
                 WHERE business_context = $1 AND source_type = 'lead' AND source_id = $2
                   AND created_by_user_id = $3 AND control_meta->>'collaborationOperationKey' = $4
                 LIMIT 1`,
                [businessContext, String(leadId), actorId, operationKey]
            );
            if (existing) {
                await client.query('COMMIT');
                transactionStarted = false;
                if (existing.control_meta.collaborationRequestHash !== requestHash) {
                    return res.status(409).json({ success: false, error: 'Запит уже використано для іншої задачі' });
                }
                return res.json({ success: true, lead: oldLead, task: existing, meta: { atomic: true, replayed: true } });
            }
            taskPayload.control_meta.collaborationOperationKey = operationKey;
            taskPayload.control_meta.collaborationRequestHash = requestHash;
        }

        const task = await getTaskEngine().createTask(taskPayload, { pool: client, afterCommit });
        const updateResult = await client.query(
            `UPDATE leads
                SET lead_type = $1,
                    pipeline_stage = $2,
                    status = $3,
                    lead_type_unrated = false
              WHERE id = $4
                AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $5
              RETURNING *`,
            ['collaboration', 'contacted', 'contact', leadId, businessContext]
        );
        if (updateResult.rows.length === 0) {
            const err = new Error('Лід не знайдено під час оновлення');
            err.statusCode = 404;
            throw err;
        }

        const updatedLead = updateResult.rows[0];
        await logCollaborationWorkflow(client, {
            oldLead,
            updatedLead,
            task,
            userId: req.user?.id
        });

        await client.query('COMMIT');
        transactionStarted = false;
        runAfterCommitCallbacks(afterCommit);

        res.json({
            success: true,
            lead: updatedLead,
            task,
            meta: {
                atomic: true,
                taskCreatedBy: 'backend',
                duplicateMode: 'reject',
                source: 'leads.collaboration_task'
            }
        });
    } catch (err) {
        if (transactionStarted) {
            await client.query('ROLLBACK').catch(() => {});
        }
        if (err?.code === 'TASK_DUPLICATE_ACTIVE' || err?.statusCode === 409) {
            return res.status(409).json({
                success: false,
                error: 'duplicate',
                code: 'TASK_DUPLICATE_ACTIVE',
                message: err.message || 'Активна задача для цього ліда вже існує',
                existingId: err.task?.id || null,
                existingStatus: err.task?.status || null
            });
        }
        if (err?.statusCode && err.statusCode >= 400 && err.statusCode < 500) {
            return res.status(err.statusCode).json({
                success: false,
                error: err.message || 'Не вдалося створити задачу співпраці',
                code: err.code || null
            });
        }
        log.error('POST /leads/:id/collaboration-task error', err);
        res.status(500).json({ success: false, error: 'Не вдалося виконати співпрацю атомарно' });
    } finally {
        client.release();
    }
});

// POST /api/leads/:id/link-customer — explicit operator-confirmed lead/customer link
router.post('/:id/link-customer', requireAction('leads.manage'), shapeRevenueResponse, async (req, res) => {
    const client = await pool.connect();
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = parseInt(req.params.id, 10);
        const requestedCustomerId = req.body?.customerId ?? req.body?.customer_id;
        const createNew = req.body?.createNew === true || req.body?.create_new === true;

        if (requestedCustomerId != null && (!['number', 'string'].includes(typeof requestedCustomerId)
            || !/^[1-9]\d*$/.test(String(requestedCustomerId)) || createNew)) {
            return res.status(400).json({ success: false, error: 'Оберіть одного клієнта.' });
        }

        await client.query('BEGIN');
        const lead = await lockLead(client, leadId, businessContext);
        requireActiveLead(lead);
        const choices = await leadCustomerChoices(client, lead, businessContext, {}, req.user);
        const seenLinks = req.body?.fromLeadChoices === true ? req.body.confirmedLinkedIds : null;
        const chosen = resolveChoice(choices, requestedCustomerId, createNew, seenLinks);
        if (req.body?.fromLeadChoices === true && (!requestedCustomerId || createNew || !choices.some(row => row.id === chosen))) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, code: 'lead_customer_changed', error: 'Збіги змінилися. Відкрийте лід повторно.' });
        }
        if ((createNew || requestedCustomerId) && choices.some(row => row.linked && row.id === chosen)) {
            const current = await client.query(
                "SELECT * FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 AND archived_at IS NULL FOR UPDATE",
                [chosen, businessContext]);
            if (!current.rowCount) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, code: 'lead_customer_changed', error: 'Клієнт недоступний.' });
            }
            await client.query('COMMIT');
            return res.json({ success: true, mode: 'already_linked', customer: mapWorkspaceCustomer(current.rows[0]), suggestions: [] });
        }

        let customer;
        let mode = 'linked_existing';
        if (requestedCustomerId) {
            const customerId = chosen;
            if (!Number.isInteger(customerId) || customerId <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({ success: false, error: 'customerId має бути додатним числом' });
            }
            const existing = await client.query(
                "SELECT * FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 AND archived_at IS NULL FOR UPDATE",
                [customerId, businessContext]
            );
            if (!existing.rows.length) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, error: 'Клієнта не знайдено' });
            }
            const existingCustomer = existing.rows[0];
            // Recheck under the row lock in case contact data changed while waiting.
            if (req.body?.fromLeadChoices === true && !matchesLeadContact(lead, existingCustomer)) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, code: 'lead_customer_changed', error: 'Збіг більше не актуальний.' });
            }
            const cardLead = leadForCard(lead, choices, customerId);
            const linkNotes = appendUniqueLeadCustomerNote(existingCustomer.notes, buildLeadCustomerNotes(lead), leadId);
            const updated = await client.query(
                `UPDATE customers
                 SET lead_id = CASE WHEN lead_id IS NULL OR lead_id = $1 THEN $1 ELSE lead_id END,
                     phone = COALESCE(NULLIF(phone, ''), $2),
                     instagram = COALESCE(NULLIF(instagram, ''), $3),
                     source = COALESCE(NULLIF(source, ''), $4),
                     child_name = COALESCE(NULLIF(child_name, ''), $5),
                     notes = $6,
                     social_identities = $7::jsonb,
                     updated_at = NOW()
                 WHERE id = $8
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $9
                 RETURNING *`,
                [
                    leadId,
                    cleanText(cardLead.phone),
                    normalizeInstagram(cardLead.instagram) || null,
                    leadCustomerSource(lead),
                    leadCustomerChildName(lead),
                    linkNotes,
                    JSON.stringify(mergeLeadSocialIdentities(existingCustomer.social_identities, cardLead)),
                    customerId,
                    businessContext
                ]
            );
            customer = updated.rows[0];
            await linkLeadCustomer(client, {
                businessContext,
                leadId,
                customerId: customer.id,
                linkType: 'operator_link',
                source: 'leads.link_customer',
                userId: req.user?.id,
                metadata: { requestedCustomerId: customer.id }
            });
        } else if (createNew) {
            const inserted = await client.query(
                `INSERT INTO customers (business_context, name, phone, instagram, child_name, source, notes, lead_id, social_identities)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
                 RETURNING *`,
                [
                    businessContext,
                    leadCustomerName(lead),
                    cleanText(lead.phone),
                    normalizeInstagram(lead.instagram) || null,
                    leadCustomerChildName(lead),
                    leadCustomerSource(lead),
                    buildLeadCustomerNotes(lead) || null,
                    leadId,
                    JSON.stringify(leadSocialIdentities(lead))
                ]
            );
            customer = inserted.rows[0];
            mode = 'created_new';
            await linkLeadCustomer(client, {
                businessContext,
                leadId,
                customerId: customer.id,
                linkType: 'operator_link',
                source: 'leads.link_customer',
                userId: req.user?.id,
                metadata: { createdNew: true }
            });
        } else {
            await client.query('ROLLBACK');
            return res.status(400).json({ success: false, error: 'Передайте customerId або createNew=true' });
        }

        const childSync = await syncLeadCelebrantsToCustomerChildren(client, lead, customer, businessContext);
        customer = childSync.customer || customer;
        await client.query(
            "INSERT INTO lead_interactions (lead_id, user_id, type, summary, details) VALUES ($1,$2,'customer_link',$3,$4::jsonb)",
            [leadId, req.user?.id, 'Прив’язано клієнта #' + customer.id, JSON.stringify({ customerId: customer.id, mode })]);

        const phone = normalizePhone(customer.phone || lead.phone);
        const suggestionsResult = await client.query(`
            SELECT id, name, phone, instagram
            FROM customers
            WHERE id <> $1 AND archived_at IS NULL
              AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4
              AND (
                ($2 <> '' AND ${validPhoneSql('phone')} AND ${normalizedPhoneSql('phone')} = $2)
                OR ($3 <> '' AND lower(regexp_replace(trim(COALESCE(instagram, '')), '^@+', '')) = $3)
              )
            ORDER BY updated_at DESC NULLS LAST, id DESC
            LIMIT 5
        `, [customer.id, phone.valid ? phone.digits : '', normalizeInstagram(customer.instagram || lead.instagram), businessContext]);

        await client.query('COMMIT');
        res.json({
            success: true,
            mode,
            mergePolicy: 'suggest_only',
            customer: mapWorkspaceCustomer(customer),
            suggestions: suggestionsResult.rows.map(mapWorkspaceCustomer)
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err.statusCode === 409) return res.status(409).json({ success: false, code: err.code, error: err.publicMessage });
        log.error('POST /leads/:id/link-customer error', err);
        res.status(500).json({ success: false, error: 'Помилка привʼязки клієнта' });
    } finally {
        client.release();
    }
});

// GET /api/leads/pipeline — pipeline funnel by stages (v29.1.0)
// Stages: new → contacted → info_sent → deal → deposit_received → waiting → completed → closed / lost
router.get('/pipeline', shapeRevenueResponse, async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const countParams = [];
        const countScopeSql = leadScopeCondition(countParams, businessScope, '');
        const result = await pool.query(`
            SELECT pipeline_stage, lead_type, COUNT(*) AS count
            FROM leads
            WHERE ${countScopeSql}
            GROUP BY pipeline_stage, lead_type
        `, countParams);

        const stages = {};
        const allStages = {};
        const typeStats = emptyLeadTypeStats();
        const operationalQueueStats = Object.fromEntries(NON_SALES_LEAD_TYPES.map(type => [type, 0]));
        const stageOrder = ['new', 'contacted', 'info_sent', 'deal', 'deposit_received', 'waiting', 'completed', 'closed', 'lost'];
        for (const s of stageOrder) {
            stages[s] = 0;
            allStages[s] = 0;
        }
        for (const r of result.rows) {
            const key = r.pipeline_stage || 'new';
            const type = VALID_LEAD_TYPES.has(r.lead_type) ? r.lead_type : SALES_LEAD_TYPE;
            const count = parseInt(r.count, 10) || 0;
            allStages[key] = (allStages[key] || 0) + count;
            typeStats[type] = (typeStats[type] || 0) + count;
            if (type === SALES_LEAD_TYPE) {
                stages[key] = (stages[key] || 0) + count;
            } else if (Object.prototype.hasOwnProperty.call(operationalQueueStats, type)) {
                operationalQueueStats[type] += count;
            }
        }

        const listResult = await fetchLeadList({
            businessScope,
            query: { ...req.query, order: 'kanban', lead_type: req.query.lead_type || undefined },
            order: 'kanban',
            limit: req.query.limit || LEADS_MAX_LIMIT,
            offset: req.query.offset || 0
        });
        if (listResult.error) {
            return res.status(400).json({ success: false, error: listResult.error });
        }

        res.json({
            success: true,
            pipeline: stages,
            salesPipeline: stages,
            allPipeline: allStages,
            classificationStats: typeStats,
            operationalQueueStats,
            salesTotal: Object.values(stages).reduce((sum, value) => sum + value, 0),
            allTotal: Object.values(allStages).reduce((sum, value) => sum + value, 0),
            meta: {
                salesLeadType: SALES_LEAD_TYPE,
                excludedLeadTypes: NON_SALES_LEAD_TYPES
            },
            leads: listResult.leads,
            pagination: listResult.pagination,
            canonicalSource: '/api/leads?order=kanban'
        });
    } catch (err) {
        log.error('GET /leads/pipeline error', err);
        res.status(500).json({ success: false, error: 'Помилка' });
    }
});
function compactLeadBookingContext(row = {}) {
    const leadId = Number.parseInt(row.id, 10);
    if (!Number.isInteger(leadId) || leadId <= 0) return null;
    const parsedChildrenCount = Number.parseInt(row.children_count, 10);
    return {
        leadId,
        childrenCount: Number.isInteger(parsedChildrenCount) && parsedChildrenCount > 0
            ? parsedChildrenCount
            : null,
        eventDate: toDateOnly(row.event_date),
        source: row.source || null
    };
}

// GET /api/leads/:id/booking-context - compact read-only context for booking handoff
router.get('/:id/booking-context', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = Number.parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний номер ліда' });
        }
        const result = await pool.query(
            `SELECT l.id,
                    COALESCE(NULLIF(lep.children_count, 0), NULLIF(l.children_count, 0)) AS children_count,
                    COALESCE(lep.preferred_date, l.event_date) AS event_date,
                    COALESCE(NULLIF(l.source, ''), NULLIF(l.source_channel, '')) AS source
             FROM leads l
             LEFT JOIN lead_event_preferences lep
               ON lep.lead_id = l.id
              AND COALESCE(lep.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             WHERE l.id = $1
               AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             LIMIT 1`,
            [leadId, businessContext]
        );
        const leadContext = compactLeadBookingContext(result.rows[0] || {});
        if (!leadContext) return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        return res.json({ success: true, leadContext });
    } catch (err) {
        log.error('GET /leads/:id/booking-context error', err);
        return res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

function omniAvailableForLeadWorkspace(user) {
    return resolveCapability(user, '/omni', { type: 'page' }).allowed;
}

async function leadConversationContextResponse(req, res, leadId, businessContext, lead = null) {
    return resolveLeadConversationContext({
        leadId,
        businessContext,
        lead,
        omniAvailable: omniAvailableForLeadWorkspace(req.user),
        limit: req.query?.conversationLimit,
    });
}

// GET /api/leads/:id/conversation-context — canonical confirmed links and separate suggestions.
router.get('/:id/conversation-context', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда' });
        }
        const context = await leadConversationContextResponse(req, res, leadId, businessContext);
        return res.json({ success: true, context });
    } catch (err) {
        if (err.status) return res.status(err.status).json({ success: false, error: err.message, code: err.code || null });
        log.error('GET /leads/:id/conversation-context error', err);
        return res.status(500).json({ success: false, error: 'Помилка завантаження контексту діалогів' });
    }
});

// POST /api/leads/:id/conversation-links — manager-confirmed link only; suggestions are never promoted automatically.
router.post('/:id/conversation-links', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        if (!omniAvailableForLeadWorkspace(req.user)) {
            return res.status(403).json({ success: false, error: 'Немає доступу до Omni' });
        }
        const leadId = parseInt(req.params.id, 10);
        const conversationId = parseInt(req.body?.conversationId ?? req.body?.conversation_id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0 || !Number.isInteger(conversationId) || conversationId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда або діалогу' });
        }
        const link = await linkManualConversationPreservingLegacyOrigin({
            businessContext,
            leadId,
            conversationId,
            source: 'lead_workspace_manual',
            createdBy: req.user?.id || null,
        });
        return res.status(201).json({ success: true, link });
    } catch (err) {
        if (err.status) return res.status(err.status).json({ success: false, error: err.message, code: err.code || null });
        log.error('POST /leads/:id/conversation-links error', err);
        return res.status(500).json({ success: false, error: 'Не вдалося прив’язати діалог' });
    }
});

// POST /api/leads/:id/conversation-links/:conversationId/make-primary — preserves origin history.
router.post('/:id/conversation-links/:conversationId/make-primary', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        if (!omniAvailableForLeadWorkspace(req.user)) {
            return res.status(403).json({ success: false, error: 'Немає доступу до Omni' });
        }
        const leadId = parseInt(req.params.id, 10);
        const conversationId = parseInt(req.params.conversationId, 10);
        if (!Number.isInteger(leadId) || leadId <= 0 || !Number.isInteger(conversationId) || conversationId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда або діалогу' });
        }
        const link = await setLeadPrimaryConversation({
            businessContext,
            leadId,
            conversationId,
            source: 'lead_workspace_manual_primary',
            createdBy: req.user?.id || null,
        });
        return res.json({ success: true, link });
    } catch (err) {
        if (err.status) return res.status(err.status).json({ success: false, error: err.message, code: err.code || null });
        log.error('POST /leads/:id/conversation-links/:conversationId/make-primary error', err);
        return res.status(500).json({ success: false, error: 'Не вдалося змінити основний діалог' });
    }
});


// GET /api/leads/:id/workspace — unified manager workspace case composition
router.get('/:id/workspace', shapeRevenueResponse, async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда' });
        }

        const leadResult = await pool.query(`
            SELECT l.*, u.name AS assigned_name, u.username AS assigned_username,
                   p.label AS program_name, p.name AS program_full_name,
                   ${LEAD_EVENT_PREFERENCE_JSON_SQL} AS event_preference,
                   (SELECT MAX(li.created_at) FROM lead_interactions li
                    WHERE li.lead_id = l.id AND li.type = 'call') AS last_call_at,
                   (SELECT MIN(li.follow_up_date)::text FROM lead_interactions li
                    WHERE li.lead_id = l.id AND li.type = '${LEAD_RETURN_LATER_TYPE}'
                      AND COALESCE(li.follow_up_done, false) = false) AS return_at,
                   (SELECT jsonb_build_object('id', s.id::text, 'state', s.state)
                    FROM staff_substitutions s
                    WHERE s.business_context = $2 AND s.source_type = 'lead'
                      AND s.source_id = l.id::text AND s.state <> 'cancelled'
                    ORDER BY (s.state = 'active') DESC, s.work_date DESC, s.id DESC
                    LIMIT 1) AS substitution
            FROM leads l
            LEFT JOIN users u ON l.assigned_to = u.id
            LEFT JOIN products p ON l.program_id = p.id
              AND COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
            LEFT JOIN LATERAL (
                SELECT lep.*
                FROM lead_event_preferences lep
                WHERE lep.lead_id = l.id
                  AND lep.business_context = COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
                ORDER BY lep.updated_at DESC NULLS LAST, lep.id DESC
                LIMIT 1
            ) lep ON true
            WHERE l.id = $1
              AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
            LIMIT 1
        `, [leadId, businessContext]);

        if (leadResult.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        }

        const rawLead = leadResult.rows[0];
        const lead = mapWorkspaceLead(rawLead);

        if (req.query?.bookingResult === '1') {
            res.set('Cache-Control', 'no-store');
            const requestId = req.get('X-Lead-Request-Id');
            if (!requestId || !/^[\w-]{8,100}$/.test(requestId)) {
                return res.status(400).json({ success: false, code: 'invalid_lead_request' });
            }
            const params = [leadId, businessContext, requestId];
            const scope = getVisibleBookingScope(req.user, params, 'b');
            const { rows } = await pool.query(
                `SELECT b.id FROM lead_interactions i
                 JOIN bookings b ON b.id = i.details->>'bookingId'
                 WHERE i.lead_id = $1 AND i.type = 'booking_handoff'
                   AND i.details->>'businessContext' = $2 AND i.details->>'requestId' = $3
                   AND COALESCE(b.business_context, 'event_genix') = $2
                   ${scope.sql}
                 LIMIT 1`, params);
            return res.json({ success: true, bookingId: rows[0]?.id || null });
        }
        const customerChoices = await leadCustomerChoices(pool, rawLead, businessContext, {}, req.user);
        if (req.query?.handoff === '1') {
            res.set('Cache-Control', 'no-store');
            return res.json({ success: true, leadContext: {
                leadId, archived: Boolean(rawLead.archived_at),
                customerName: lead.clientName, customerPhone: lead.phone, instagram: lead.instagram,
                topic: lead.topic, message: lead.message, page: lead.page, sessionType: lead.sessionType,
                choices: customerChoices
            } });
        }
        const bookingCustomerId = customerChoices.length === 1 && customerChoices[0].linked ? customerChoices[0].id : null;
        const customerLookupParams = [bookingCustomerId, businessContext];
        const customerBookingScope = getVisibleBookingScope(req.user, customerLookupParams, 'b');
        const customerResult = await optionalWorkspaceQuery(`
            SELECT c.*,
                   COALESCE(b_agg.booking_count, 0) AS real_total_bookings,
                   COALESCE(b_agg.booking_spent, 0) AS real_total_spent,
                   b_agg.real_first_visit,
                   b_agg.real_last_visit
            FROM customers c
            LEFT JOIN (
                SELECT b.customer_id,
                       COUNT(*) AS booking_count,
                       COALESCE(SUM(b.price), 0) AS booking_spent,
                       MIN(b.date) AS real_first_visit,
                       MAX(b.date) AS real_last_visit
                FROM bookings b
                WHERE LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) != 'cancelled'
                  AND COALESCE(b.business_context, 'event_genix') = $2
                  ${customerBookingScope.sql}
                GROUP BY b.customer_id
            ) b_agg ON b_agg.customer_id = c.id
            WHERE COALESCE(c.business_context, 'event_genix') = $2 AND c.id = $1 AND c.archived_at IS NULL
        `, customerLookupParams);
        let customer = mapWorkspaceCustomer(customerResult.rows[0]);
        if (customer?.id) {
            const childRows = await loadWorkspaceCustomerChildren(customer.id, businessContext);
            customer = applyWorkspaceCustomerChildren(customer, childRows);
        }
        const customerId = customer?.id || bookingCustomerId || null;
        const customerCard = customer ? buildCustomerCardCompat(rawLead, customer) : null;

        const bookingConditions = [];
        const bookingParams = [];
        if (customerId) {
            bookingParams.push(customerId);
            bookingConditions.push(`b.customer_id = $${bookingParams.length}`);
        }
        const ownIds = directIds(rawLead, await bookingReceipts(pool, leadId, businessContext));
        bookingParams.push(ownIds);
        const ownRef = '$' + bookingParams.length;
        bookingConditions.push(`b.id = ANY(${ownRef}::text[])`);
        bookingParams.push(businessContext);
        const bookingBusinessRef = `$${bookingParams.length}`;
        const bookingVisibility = getVisibleBookingScope(req.user, bookingParams, 'b');
        const bookingsResult = bookingConditions.length > 0
            ? await pool.query(`
                SELECT b.*, ${collectedMinorSql} AS collected_minor
                FROM bookings b
                WHERE (${bookingConditions.join(' OR ')})
                  AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = ${bookingBusinessRef}
                  AND NULLIF(b.linked_to, '') IS NULL
                  ${bookingVisibility.sql}
                ORDER BY (b.id = ANY(${ownRef}::text[])) DESC, b.date DESC NULLS LAST, b.time DESC NULLS LAST
                LIMIT 12 + cardinality(${ownRef}::text[])
            `, bookingParams)
            : { rows: [] };
        const bookings = bookingsResult.rows.map(row => mapWorkspaceBooking(row, ownIds.includes(row.id) ? row.id : null));
        const exactBookingIds = bookings
            .filter(b => b.isLeadBooking)
            .map(b => String(b.id))
            .filter(Boolean);

        // Only tasks linked to this lead or to the lead's own booking. Name/phone
        // text matches pulled in unrelated tasks (L-08), archived ones are hidden.
        const taskConditions = [];
        const taskParams = [];
        taskParams.push(String(lead.id));
        taskConditions.push(`(t.source_type = 'lead' AND t.source_id = $${taskParams.length})`);
        if (exactBookingIds.length > 0) {
            taskParams.push(exactBookingIds);
            taskConditions.push(`(t.source_type = 'booking' AND t.source_id = ANY($${taskParams.length}::text[]))`);
        }
        taskParams.push(businessContext);
        const taskBusinessRef = `$${taskParams.length}`;
        const taskVisibility = buildTaskVisibilityScope(req.user, taskParams, 't');
        const tasksResult = taskConditions.length > 0
            ? await optionalWorkspaceQuery(`
                SELECT t.*
                FROM tasks t
                WHERE (${taskConditions.join(' OR ')})
                  AND COALESCE(t.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = ${taskBusinessRef}
                  AND COALESCE(t.status, '') <> 'archived'
                  ${taskVisibility}
                ORDER BY
                    CASE WHEN t.status = 'done' THEN 3 WHEN t.status = 'in_progress' THEN 0 ELSE 1 END,
                    CASE WHEN t.deadline IS NOT NULL AND t.deadline < NOW() THEN 0 ELSE 1 END,
                    CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
                    COALESCE(t.deadline, t.created_at) ASC
                LIMIT 12
            `, taskParams)
            : { rows: [] };
        const tasks = tasksResult.rows.map(row => mapWorkspaceTask(row, lead.id, exactBookingIds));

        const interactionsResult = await optionalWorkspaceQuery(`
            SELECT li.*, u.name AS manager_name
            FROM lead_interactions li
            LEFT JOIN users u ON li.user_id = u.id
            WHERE li.lead_id = $1
            ORDER BY li.created_at DESC
            LIMIT 50
        `, [leadId]);

        const communicationsResult = customerId
            ? await optionalWorkspaceQuery(`
                SELECT cl.*, u.name AS created_by_name
                FROM communication_log cl
                LEFT JOIN users u ON cl.created_by = u.id
                WHERE cl.customer_id = $1
                ORDER BY cl.created_at DESC
                LIMIT 8
            `, [customerId])
            : { rows: [] };

        const conversationContext = await leadConversationContextResponse(req, res, leadId, businessContext, rawLead);

        // The event cue belongs to this lead only: its own date or its own booking,
        // never an older booking of the same customer (X-06).
        const eventDates = [
            lead.eventPreference?.preferredDate || lead.eventDate,
            ...bookings.filter(b => b.isLeadBooking).map(b => b.date)
        ].map(toDateOnly).filter(Boolean).sort();
        const nextEventDate = eventDates.find(d => calculateDaysUntil(d) >= 0) || eventDates[0] || null;
        const openTasks = tasks.filter(t => !['done', 'cancelled', 'archived'].includes(t.status));
        const overdueTasks = openTasks.filter(t => t.deadline && new Date(t.deadline) < new Date());
        const dueSoonTasks = openTasks.filter(t => {
            if (!t.deadline) return false;
            const diffHours = (new Date(t.deadline) - new Date()) / 3600000;
            return diffHours >= 0 && diffHours <= 48;
        });
        const dueFollowUps = interactionsResult.rows.filter(i => i.follow_up_date && !i.follow_up_done && calculateDaysUntil(i.follow_up_date) <= 1);

        res.json({
            success: true,
            workspace: {
                lead,
                contract: leadWorkspaceContract(),
                canonical: {
                    statusField: 'pipeline_stage',
                    stage: lead.pipelineStage,
                    aggregateStatus: lead.status,
                    aggregateStatusFromStage: STAGE_TO_STATUS[lead.pipelineStage] || lead.status || 'new'
                },
                customer,
                customerChoices,
                customerCard,
                bookings,
                tasks,
                interactions: interactionsResult.rows.map(row => row.type === 'booking_handoff'
                    ? { ...row, details: { bookingId: row.details?.bookingId } } : row),
                communications: communicationsResult.rows,
                conversationContext,
                conversations: conversationContext.confirmedLinks,
                urgency: {
                    eventDate: nextEventDate,
                    daysUntilEvent: calculateDaysUntil(nextEventDate),
                    openTasks: openTasks.length,
                    overdueTasks: overdueTasks.length,
                    dueSoonTasks: dueSoonTasks.length,
                    dueFollowUps: dueFollowUps.length
                }
            }
        });
    } catch (err) {
        log.error('GET /leads/:id/workspace error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження робочого простору ліда' });
    }
});

// ============================================================
// v29.1.0: Mailing List (MUST be before /:id routes)
// ============================================================

// GET /api/leads/mailing — get mailing list
router.get('/mailing', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(`
            SELECT m.*, l.client_name AS lead_name
            FROM mailing_list m
            LEFT JOIN leads l
              ON m.lead_id = l.id
             AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            WHERE COALESCE(m.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            ORDER BY m.created_at DESC LIMIT 500
        `, [businessContext]);
        res.json({ success: true, list: result.rows });
    } catch (err) {
        log.error('GET /leads/mailing error', err);
        res.status(500).json({ success: false, error: 'Помилка' });
    }
});

// POST /api/leads/mailing — add contact to mailing list
router.post('/mailing', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const { name, phone, email, source_channel, contact_value, lead_id, notes } = req.body;
        if (!name && !phone) {
            return res.status(400).json({ success: false, error: "Ім'я або телефон обов'язкові" });
        }
        await assertScopedLeadReference(pool, 'leads', lead_id || null, businessContext);
        const result = await pool.query(`
            INSERT INTO mailing_list (business_context, name, phone, email, source_channel, contact_value, lead_id, notes)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            ON CONFLICT (business_context, phone) WHERE phone IS NOT NULL DO UPDATE SET
                name = COALESCE(EXCLUDED.name, mailing_list.name),
                email = COALESCE(EXCLUDED.email, mailing_list.email),
                source_channel = COALESCE(EXCLUDED.source_channel, mailing_list.source_channel),
                notes = COALESCE(EXCLUDED.notes, mailing_list.notes)
            RETURNING *
        `, [businessContext, name || null, phone || null, email || null, source_channel || null,
            contact_value || null, lead_id || null, notes || null]);

        res.json({ success: true, entry: result.rows[0] });
    } catch (err) {
        if (err instanceof LeadStageTransitionError || err?.name === 'LeadReferenceIntegrityError') {
            return res.status(err.statusCode || 400).json({ success: false, error: err.message, code: err.code });
        }
        log.error('POST /leads/mailing error', err);
        res.status(500).json({ success: false, error: 'Помилка додавання до розсилки' });
    }
});

// DELETE /api/leads/mailing/:id — remove from mailing list
router.delete('/mailing/:id', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(
            `DELETE FROM mailing_list
             WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             RETURNING id`,
            [req.params.id, businessContext]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Запис не знайдено' });
        }
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /leads/mailing/:id error', err);
        res.status(500).json({ success: false, error: 'Помилка' });
    }
});

// DELETE /api/leads/:id
// X-11 (DELETE-ARCHIVE): "delete" archives the lead. Its history, card,
// customer links, event preferences and bookings stay; restore brings it back.
async function changeLeadArchive(change, options) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await change(client, 'leads', options);
        if (['archived', 'restored'].includes(result.status)) {
            await client.query(
                `INSERT INTO lead_interactions (lead_id, user_id, type, summary, details)
                 VALUES ($1, $2, $3, $4, '{}'::jsonb)`,
                [options.id, options.userId, result.status,
                    result.status === 'archived' ? 'Лід перенесено в архів' : 'Лід відновлено з архіву']
            );
        }
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

router.delete('/:id', requireAction('leads.manage'), async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await changeLeadArchive(archiveRecord, {
            id: req.params.id,
            businessContext,
            userId: req.user?.id || null
        });
        if (result.status === 'not_found') return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        res.json(archiveResponse(result));
    } catch (err) {
        log.error('DELETE /leads/:id archive error', err);
        res.status(500).json({ success: false, error: 'Не вдалося перенести лід в архів' });
    }
});

router.post('/:id/restore', requireAction('leads.manage'), async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await changeLeadArchive(restoreRecord, {
            id: req.params.id,
            businessContext,
            userId: req.user?.id || null
        });
        if (result.status === 'not_found') return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        res.json(archiveResponse(result));
    } catch (err) {
        log.error('POST /leads/:id/restore error', err);
        res.status(500).json({ success: false, error: 'Не вдалося відновити лід' });
    }
});

// GET /api/leads/product-requests — Event Genix product requests from the landing (L-19).
// A plain list outside the park sales funnel, ready to move to another CRM.
// These are requests for the Event Genix platform itself, so they belong to
// the platform owner: only `creator` reads them, park managers get 403.
router.get('/product-requests', requireAction('leads.product_requests.view'), async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, client_name, phone, package_label, park_name, contact_method,
                    source_label, consent, notes, status, created_at
               FROM product_requests
              ORDER BY created_at DESC, id DESC
              LIMIT $1`,
            [PRODUCT_REQUEST_LIST_LIMIT]
        );
        res.json({
            success: true,
            requests: result.rows.map(row => ({
                id: row.id,
                clientName: row.client_name,
                phone: row.phone,
                packageLabel: row.package_label,
                parkName: row.park_name,
                contactMethod: row.contact_method,
                sourceLabel: row.source_label,
                consent: row.consent === true,
                notes: row.notes,
                status: row.status,
                createdAt: row.created_at
            }))
        });
    } catch (err) {
        log.error('GET /leads/product-requests error', err);
        res.status(500).json({ success: false, error: 'Не вдалося завантажити запити на продукт' });
    }
});

// ============================================================
// v29.1.0: Customer Cards
// ============================================================

// GET /api/leads/:id/card — get customer card for lead
router.get('/:id/card', shapeRevenueResponse, async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadResult = await pool.query(
            `SELECT *
             FROM leads
             WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             LIMIT 1`,
            [req.params.id, businessContext]
        );
        if (!leadResult.rows.length) {
            return res.json({ success: true, deprecated: true, card: null, customer: null });
        }
        const lead = leadResult.rows[0];
        const { customer, mode, choices } = await resolveDealCard(pool, lead, businessContext, req.user);
        res.json({
            success: true,
            deprecated: true,
            source: 'customers',
            ...(mode ? { customerLinkMode: mode, customerChoices: choices || [] } : {}),
            card: customer ? buildCustomerCardCompat(lead, customer) : null,
            customer: mapWorkspaceCustomer(customer)
        });
    } catch (err) {
        log.error('GET /leads/:id/card error', err);
        res.status(500).json({ success: false, error: 'Помилка' });
    }
});

// POST /api/leads/:id/card — create/update customer card
router.post('/:id/card', requireRevenueForExplicitFields('budget_approx', 'budgetApprox'), shapeRevenueResponse, async (req, res) => {
    let client;
    let businessContext = null;
    let leadId = null;
    try {
        businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        leadId = parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда' });
        }
        const { event_type, event_date, guest_count, children_count, budget_approx, how_found, email, channel, notes } = req.body;
        const budgetValue = parseOptionalNonNegativeInt(budget_approx, 'budget_approx');
        if (budgetValue.error) {
            return res.status(400).json({ success: false, error: budgetValue.error });
        }

        client = await pool.connect();
        await client.query('BEGIN');
        await applyLeadPatchTransactionGuards(client);

        const leadResult = await client.query(
            `SELECT *
             FROM leads
             WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             FOR UPDATE`,
            [leadId, businessContext]
        );
        if (leadResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Лід не знайдено' });
        }

        let lead = leadResult.rows[0];
        if (lead.archived_at) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, code: 'lead_archived', error: 'Ліда архівовано.' });
        }
        const leadUpdates = [];
        const leadParams = [];
        if (event_date !== undefined) {
            leadParams.push(event_date || null);
            leadUpdates.push(`event_date = $${leadParams.length}`);
        }
        if (children_count !== undefined) {
            leadParams.push(children_count || null);
            leadUpdates.push(`children_count = $${leadParams.length}`);
        }
        if (budgetValue.provided) {
            leadParams.push(budgetValue.value);
            leadUpdates.push(`potential_value = $${leadParams.length}`);
        }
        if (leadUpdates.length) {
            leadParams.push(leadId, businessContext);
            const updatedLead = await client.query(
                `UPDATE leads
                 SET ${leadUpdates.join(', ')}, updated_at = NOW()
                 WHERE id = $${leadParams.length - 1}
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $${leadParams.length}
                 RETURNING *`,
                leadParams
            );
            lead = updatedLead.rows[0] || lead;
        }

        const ensured = await ensureDealCustomerForLead(client, lead, businessContext, {
            user: req.user,
            userId: req.user?.id,
            source: 'leads.card_compat',
            linkType: 'legacy_card_compat'
        });
        if (!ensured?.customer) {
            await client.query('ROLLBACK');
            return res.status(409).json({ success: false, code: 'lead_customer_choice_required',
                error: 'Уточніть клієнта в картці ліда.', customerChoices: ensured?.choices || [] });
        }
        const legacyNote = buildLegacyCustomerCardNotes(leadId, {
            id: `lead:${leadId}`,
            event_type: event_type || null,
            event_date: event_date || null,
            guest_count: guest_count || null,
            children_count: children_count || null,
            budget_approx: budgetValue.provided ? budgetValue.value : (lead.potential_value ?? null),
            how_found: how_found || null,
            email: email || null,
            channel: channel || null,
            notes: notes || null
        });
        let customer = ensured?.customer || null;
        if (customer && legacyNote.text) {
            const nextNotes = upsertMarkedNote(customer.notes, legacyNote.marker, legacyNote.text);
            if (nextNotes !== cleanText(customer.notes)) {
                const customerUpdate = await client.query(
                    `UPDATE customers
                     SET notes = $1, updated_at = NOW()
                     WHERE id = $2
                       AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
                     RETURNING *`,
                    [nextNotes, customer.id, businessContext]
                );
                customer = customerUpdate.rows[0] || customer;
            }
        }

        await client.query('COMMIT');
        log.info(`Customer compat card saved to customers for lead ${leadId}`);
        res.json({
            success: true,
            deprecated: true,
            source: 'customers',
            card: buildCustomerCardCompat(lead, customer),
            customer: mapWorkspaceCustomer(customer),
            customerLinkMode: ensured?.mode || null
        });
    } catch (err) {
        if (client) await client.query('ROLLBACK').catch(() => {});
        const mappedError = mapLeadPatchError(err, req, res);
        if (mappedError) {
            log.warn('POST /leads/:id/card retryable write conflict', {
                leadId,
                businessContext,
                error: err.message,
                code: err.code,
                constraint: err.constraint,
                requestId: mappedError.payload.requestId || null
            });
            return res.status(mappedError.status).json(mappedError.payload);
        }
        log.error('POST /leads/:id/card error', err);
        res.status(500).json({ success: false, error: 'Помилка збереження картки' });
    } finally {
        if (client) client.release();
    }
});

// ============================================================
// v29.1.0: Deposit auto-distribute (fire-and-forget)
// ============================================================

function subtractDays(dateStr, days) {
    if (!dateStr) return null;
    const d = new Date(dateStr);
    d.setDate(d.getDate() - days);
    return d.toISOString().split('T')[0];
}

function taskActiveSql(alias = 't') {
    return `COALESCE(${alias}.status, 'todo') NOT IN ('done','archived','cancelled')`;
}

function depositContextLabel(value, fallback) {
    return cleanText(value) || fallback;
}

function depositTaskClientName(lead = {}, projection = {}) {
    return depositContextLabel(
        projection.display?.clientName
            || projection.deposit?.clientNameSnapshot
            || lead.client_name
            || lead.phone
            || lead.instagram,
        `lead #${lead.id}`
    );
}

function depositTaskEventDate(lead = {}, projection = {}) {
    return depositContextLabel(
        projection.display?.eventDate
            || projection.deposit?.eventDate
            || lead.event_date,
        'not specified'
    );
}

function depositTaskBanquetNumber(projection = {}, context = {}) {
    return depositContextLabel(
        projection.display?.banquetNumber
            || projection.deposit?.banquetNumberSnapshot
            || projection.banquetGroupId
            || projection.bookingId
            || context.banquetGroupId
            || context.primaryBookingId
            || context.bookingId,
        projection.needsBookingLink ? 'booking link required' : 'not specified'
    );
}

async function findActiveDepositTask(depositId, businessContext) {
    const id = parseInt(depositId, 10);
    if (!Number.isInteger(id) || id <= 0) return null;
    const result = await pool.query(
        `SELECT *
           FROM tasks t
          WHERE ${taskActiveSql('t')}
            AND COALESCE(t.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            AND (
                (t.source_type = 'banquet_deposit' AND t.source_id = $2)
                OR (t.source_entity_type = 'banquet_deposit' AND t.source_entity_id = $2)
            )
          ORDER BY t.id ASC
          LIMIT 1`,
        [businessContext, String(id)]
    );
    return result.rows[0] || null;
}

async function loadActiveTaskById(taskId, businessContext) {
    const id = parseInt(taskId, 10);
    if (!Number.isInteger(id) || id <= 0) return null;
    const result = await pool.query(
        `SELECT *
           FROM tasks t
          WHERE t.id = $1
            AND ${taskActiveSql('t')}
            AND COALESCE(t.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
          LIMIT 1`,
        [id, businessContext]
    );
    return result.rows[0] || null;
}

async function findAccountantTaskOwner(businessContext, actor) {
    const params = [];
    const access = businessUserAccessSql(actor, params, 'users', businessContext);
    const legacyContextRef = access.membershipMode ? null : `$${params.push(businessContext)}`;
    const result = await pool.query(
        `SELECT id, username, name, ${access.roleSql} AS role
           FROM users
          WHERE COALESCE(is_active, true) = true
            AND (
                ${access.roleSql} = 'accountant'
                OR 'accountant' = ANY(COALESCE(${access.extraRolesSql}, ARRAY[]::text[]))
            )
            ${access.condition}
            ${access.membershipMode ? '' : `AND (
                business_contexts IS NULL
                OR array_length(business_contexts, 1) IS NULL
                OR ${legacyContextRef} = ANY(business_contexts)
            )`}
          ORDER BY CASE WHEN ${access.roleSql} = 'accountant' THEN 0 ELSE 1 END,
                   COALESCE(NULLIF(name, ''), username),
                   id
          LIMIT 1`,
        params
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
        id: row.id,
        username: row.username,
        name: row.name || null,
        label: row.name || row.username || `User #${row.id}`
    };
}

function buildDepositAccountantTaskPayload({ lead, user, businessContext, handoff, accountant }) {
    const projection = handoff?.projection || {};
    const context = handoff?.context || {};
    const deposit = handoff?.deposit || projection.deposit || {};
    const depositId = deposit.id || projection.deposit?.id;
    const clientName = depositTaskClientName(lead, projection);
    const eventDate = depositTaskEventDate(lead, projection);
    const banquetNumber = depositTaskBanquetNumber(projection, context);
    const bookingId = projection.bookingId || context.primaryBookingId || context.bookingId || lead.booking_id || null;
    const banquetGroupId = projection.banquetGroupId || context.banquetGroupId || null;
    const needsBookingLink = projection.needsBookingLink === true || deposit.status === 'needs_booking_link';
    const missingBookingLine = needsBookingLink
        ? "Booking is not linked yet: first link the lead to a booking/banquet, then confirm the deposit."
        : `Booking: ${bookingId || 'not specified'}.`;

    return {
        title: `Завдаток: перевірити оплату - ${clientName}`,
        description: [
            'Перевірити, чи надійшов завдаток, і заповнити підтвердження.',
            `Клієнт: ${clientName}.`,
            `Дата святкування: ${eventDate}.`,
            `Банкет: ${banquetNumber}.`,
            missingBookingLine,
            `Лід: #${lead.id}.`,
            'Потрібно зафіксувати суму, спосіб внесення (cash/card) і дату отримання.'
        ].filter(Boolean).join('\n'),
        category: 'finance',
        subcategory: 'banquet_deposit',
        date: todayKyivDateString(),
        priority: needsBookingLink ? 'high' : 'normal',
        created_by: user?.username || user?.id || 'lead_deposit',
        created_by_user_id: user?.id || null,
        source_type: 'banquet_deposit',
        source_id: String(depositId),
        source_entity_type: 'banquet_deposit',
        source_entity_id: String(depositId),
        owner_user_id: accountant?.id || null,
        assigned_to: accountant?.label || 'Бухгалтер',
        owner: accountant?.label || 'Бухгалтер',
        owner_role: 'accountant',
        businessContext,
        duplicateMode: 'skip',
        source_module: 'leads.deposit_received',
        control_meta: {
            depositId,
            leadId: lead.id,
            bookingId,
            banquetGroupId,
            businessContext,
            actionRoute: 'PATCH /api/leads/:id',
            stage: 'deposit_received',
            needsBookingLink,
            clientName,
            eventDate,
            banquetNumber
        }
    };
}

async function createAccountantDepositTaskOnce(lead, user, options = {}) {
    if (!options.enteredDepositStage) return null;
    const businessContext = normalizeBusinessContext(options.businessContext || lead.business_context || lead.businessContext);
    const handoff = await getBanquetDeposits().createOrLoadDepositHandoff({
        leadId: lead.id,
        businessContext,
        user,
        source: 'leads.deposit_received',
        sourceKind: 'manager_handoff',
        sourcePayload: {
            route: 'PATCH /api/leads/:id',
            oldStage: options.oldStage || null,
            newStage: options.newStage || 'deposit_received',
            bookingId: lead.booking_id || null
        },
        meta: {
            actionRoute: 'PATCH /api/leads/:id',
            actorUserId: user?.id || null
        }
    });
    const depositId = handoff?.deposit?.id || handoff?.projection?.deposit?.id;
    if (!depositId) {
        log.warn(`[LeadDeposit] Handoff did not return deposit id for lead ${lead.id}`);
        return null;
    }

    const existingStoredTask = handoff.deposit?.accountantTaskId
        ? await loadActiveTaskById(handoff.deposit.accountantTaskId, businessContext)
        : null;
    const existingSourceTask = existingStoredTask || await findActiveDepositTask(depositId, businessContext);
    if (existingSourceTask?.id) {
        if (!handoff.deposit?.accountantTaskId || Number(handoff.deposit.accountantTaskId) !== Number(existingSourceTask.id)) {
            await getBanquetDeposits().attachAccountantTask({
                depositId,
                businessContext,
                accountantTaskId: existingSourceTask.id,
                sourcePayload: { source: 'leads.deposit_received.reuse_active_task' },
                meta: { reusedActiveTask: true }
            });
        }
        return existingSourceTask;
    }

    const accountant = await findAccountantTaskOwner(businessContext, user);
    const task = await getTaskEngine().createTask(
        buildDepositAccountantTaskPayload({ lead, user, businessContext, handoff, accountant })
    );
    if (task?.id) {
        await getBanquetDeposits().attachAccountantTask({
            depositId,
            businessContext,
            accountantTaskId: task.id,
            sourcePayload: { source: 'leads.deposit_received.create_task' },
            meta: { createdFromLeadStage: true }
        });
    }
    return task;
}

async function onDepositReceived(lead, user, options = {}) {
    const isTestMode = process.env.TEST_MODE === 'true';
    const prefix = isTestMode ? '[TEST] ' : '';
    const businessContext = normalizeBusinessContext(options.businessContext || lead.business_context || lead.businessContext);
    const tasks = [];

    try {
        await createAccountantDepositTaskOnce(lead, user, {
            ...options,
            businessContext
        });
    } catch (e) {
        log.error('Failed to create accountant deposit task', e);
    }

    // 1. Art department (poster)
    tasks.push({
        title: `${prefix}Афіша: ${lead.quality_category || 'подія'} — ${lead.client_name}`,
        description: `Дата події: ${lead.event_date || 'не вказана'}. Клієнт: ${lead.phone || 'тел не вказано'}`,
        category: 'art',
        due_date: subtractDays(lead.event_date, 3),
        priority: 'high'
    });

    // 2. Kitchen (menu)
    tasks.push({
        title: `${prefix}Меню: ${lead.quality_category || 'подія'} ${lead.event_date || ''}`,
        description: `Клієнт: ${lead.client_name}`,
        category: 'kitchen',
        due_date: subtractDays(lead.event_date, 2),
        priority: 'medium'
    });

    // 3. Admin (staffing)
    tasks.push({
        title: `${prefix}Персонал: ${lead.event_date || 'дата TBD'} — скільки людей потрібно`,
        description: `Клієнт: ${lead.client_name}, тип: ${lead.quality_category || 'не вказано'}`,
        category: 'admin',
        due_date: subtractDays(lead.event_date, 3),
        priority: 'high'
    });

    for (const task of tasks) {
        try {
            await getTaskEngine().createTask({
                title: task.title,
                description: task.description,
                category: task.category || 'sales',
                date: task.due_date || null,
                priority: task.priority || 'normal',
                created_by: user?.username || user?.id || 'lead_deposit',
                source_type: 'lead',
                source_id: String(lead.id),
                source_entity_type: 'lead',
                source_entity_id: String(lead.id),
                businessContext,
                duplicateMode: 'skip'
            });
        } catch (e) {
            log.error(`Failed to create task: ${task.title}`, e);
        }
    }

    // Telegram notification to director (if available)
    try {
        const { sendTelegramMessage } = require('../services/telegram');
        const chatId = process.env.BOSS_TELEGRAM_ID || process.env.TELEGRAM_DEFAULT_CHAT_ID;
        if (chatId && typeof sendTelegramMessage === 'function') {
            await sendTelegramMessage(chatId,
                `💰 ${prefix}Завдаток отримано!\n` +
                `Клієнт: ${lead.client_name}\n` +
                `Подія: ${lead.quality_category || 'не вказано'} ${lead.event_date || ''}\n` +
                `📋 Створено ${tasks.length} задач(і)`, { company: businessContext, standardNotice: true }
            );
        }
    } catch (e) { /* non-blocking */ }

    log.info(`Deposit received for lead ${lead.id}: ${tasks.length} tasks created`);
}

async function onCollaborationLead(lead, user) {
    const contact = [lead.phone, lead.instagram ? `@${lead.instagram}` : null].filter(Boolean).join(' / ');
    await getTaskEngine().createTask({
        title: `Співпраця: ${lead.client_name || contact || `лід #${lead.id}`}`,
        description: [
            `Оцінити запит на співпрацю з ліда #${lead.id}.`,
            lead.client_name ? `Контакт: ${lead.client_name}` : null,
            contact ? `Канал: ${contact}` : null,
            lead.notes ? `Нотатки: ${String(lead.notes).slice(0, 600)}` : null
        ].filter(Boolean).join('\n'),
        category: 'operational',
        date: todayKyivDateString(),
        priority: 'normal',
        created_by: user?.username || user?.id || 'lead_collaboration',
        created_by_user_id: user?.id || null,
        source_type: 'lead',
        source_id: String(lead.id),
        source_entity_type: 'lead',
        source_entity_id: String(lead.id),
        businessContext: normalizeBusinessContext(lead.business_context || lead.businessContext),
        duplicateMode: 'skip'
    });
}

// Log pipeline stage change to lead_interactions
async function logStageChange(queryable, { leadId, oldStage, newStage, oldStatus, newStatus, userId, source = 'leads.patch' }) {
    await queryable.query(`
        INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
        VALUES ($1, $2, 'status_change', $3, $4::jsonb, NOW())
    `, [
        leadId,
        userId || null,
        `Pipeline: ${oldStage || 'new'} -> ${newStage || 'new'}`,
        JSON.stringify({
            oldStage: oldStage || 'new',
            newStage: newStage || 'new',
            oldStatus: oldStatus || null,
            newStatus: newStatus || null,
            source
        })
    ]);
}

// Auto-add to mailing list
async function addToMailingIfNeeded(lead) {
    if (!lead.phone && !lead.client_name) return;
    const businessContext = normalizeBusinessContext(lead.business_context || lead.businessContext);
    const noteByType = {
        informational: 'Інформаційний запит',
        low_quality: 'Неякісний лід / майбутній контакт',
        collaboration: 'Співпраця',
        quality: 'Втрачений клієнт'
    };
    try {
        await pool.query(`
            INSERT INTO mailing_list (business_context, name, phone, source_channel, lead_id, notes)
            VALUES ($1, $2, $3, $4, $5, $6)
            ON CONFLICT (business_context, phone) WHERE phone IS NOT NULL DO NOTHING
        `, [businessContext, lead.client_name, lead.phone, lead.source_channel || 'unknown', lead.id,
            noteByType[lead.lead_type || 'quality'] || 'Втрачений клієнт']);
    } catch (e) { /* dedup */ }
}

// ============================================================
// Lead workspace (S6): next step, quick note, contact matches, loss report
// ============================================================

const LEAD_NEXT_ACTION_MAX_LENGTH = 300;
const LEAD_QUICK_NOTE_MAX_LENGTH = 2000;
const LEAD_QUICK_NOTE_TYPES = new Set(['note', 'call']);
const LEAD_OPEN_STAGES_SQL = `('new', 'contacted', 'info_sent', 'deal', 'deposit_received', 'waiting')`;

function parseLeadNextActionPatch(body = {}) {
    const result = { textProvided: false, atProvided: false, text: null, at: null, error: null };
    const rawText = body.next_action !== undefined ? body.next_action : body.nextAction;
    const rawAt = body.next_action_at !== undefined ? body.next_action_at : body.nextActionAt;
    if (rawText !== undefined) {
        if (rawText !== null && typeof rawText !== 'string') {
            result.error = 'Наступний крок має бути текстом';
            return result;
        }
        const text = cleanText(rawText);
        if (text && text.length > LEAD_NEXT_ACTION_MAX_LENGTH) {
            result.error = `Наступний крок — до ${LEAD_NEXT_ACTION_MAX_LENGTH} символів`;
            return result;
        }
        result.textProvided = true;
        result.text = text || null;
    }
    if (rawAt !== undefined) {
        if (rawAt === null || rawAt === '') {
            result.atProvided = true;
            result.at = null;
        } else {
            const parsed = new Date(rawAt);
            if (typeof rawAt !== 'string' || Number.isNaN(parsed.getTime())) {
                result.error = 'Некоректна дата наступного кроку';
                return result;
            }
            result.atProvided = true;
            result.at = parsed.toISOString();
        }
    }
    return result;
}

function leadLossReportMonth(value) {
    const raw = String(value || '').trim();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return raw;
    if (raw) return null;
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' }).slice(0, 7);
}

// GET /api/leads/lost-reasons?month=YYYY-MM — sales (quality) losses grouped by reason
router.get('/lost-reasons', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const month = leadLossReportMonth(req.query.month);
        if (!month) {
            return res.status(400).json({ success: false, error: 'Місяць має бути у форматі РРРР-ММ' });
        }
        const result = await pool.query(`
            WITH lost AS (
                SELECT l.id,
                       COALESCE(l.lead_type, 'quality') AS lead_type,
                       NULLIF(BTRIM(split_part(COALESCE(l.lost_reason, ''), ':', 1)), '') AS reason,
                       COALESCE(lost_at.at, l.updated_at, l.created_at) AS lost_at
                FROM leads l
                LEFT JOIN LATERAL (
                    SELECT MAX(li.created_at) AS at
                    FROM lead_interactions li
                    WHERE li.lead_id = l.id
                      AND li.type = 'status_change'
                      AND li.details->>'newStage' = 'lost'
                ) lost_at ON true
                WHERE COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
                  AND l.archived_at IS NULL
                  AND COALESCE(l.pipeline_stage, 'new') = 'lost'
            )
            SELECT lead_type = 'quality' AS sales, COALESCE(reason, 'Без причини') AS reason, COUNT(*)::int AS count
            FROM lost
            WHERE lost_at >= ($2::text || '-01')::date
              AND lost_at < (($2::text || '-01')::date + INTERVAL '1 month')
            GROUP BY 1, 2
            ORDER BY 3 DESC, 2 ASC
        `, [businessContext, month]);
        const reasons = result.rows.filter(row => row.sales).map(row => ({ reason: row.reason, count: row.count }));
        const total = reasons.reduce((sum, row) => sum + row.count, 0);
        const nonSalesTotal = result.rows.filter(row => !row.sales).reduce((sum, row) => sum + row.count, 0);
        res.json({ success: true, month, total, reasons, nonSalesTotal });
    } catch (err) {
        log.error('GET /leads/lost-reasons error', err);
        res.status(500).json({ success: false, error: 'Не вдалося зібрати причини втрат' });
    }
});

// POST /api/leads/contact-matches { phone, instagram, excludeLeadId } — duplicate hint for the lead form.
// POST keeps phone numbers out of URLs and access logs.
router.post('/contact-matches', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        // Duplicate key: canonical digits of a valid number only (S1 services/phone.js).
        const phoneParsed = normalizePhone(req.body?.phone);
        const phoneKey = phoneParsed.valid ? phoneParsed.digits : '';
        const instagramKey = normalizeInstagram(req.body?.instagram);
        const excludeLeadId = parseInt(req.body?.excludeLeadId, 10);
        if (!phoneKey && !instagramKey) {
            return res.json({ success: true, customers: [], leads: [] });
        }
        const customerParams = [businessContext, phoneKey, instagramKey || ''];
        const leadParams = [...customerParams, Number.isInteger(excludeLeadId) ? excludeLeadId : 0];
        const [customers, leads] = await Promise.all([
            pool.query(`
                SELECT c.id, c.name, c.phone, c.instagram
                FROM customers c
                WHERE COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
                  AND c.archived_at IS NULL
                  AND (
                      ($2 <> '' AND ${validPhoneSql('c.phone')} AND ${normalizedPhoneSql('c.phone')} = $2)
                      OR ($3 <> '' AND lower(regexp_replace(trim(COALESCE(c.instagram, '')), '^@+', '')) = $3)
                  )
                ORDER BY c.updated_at DESC NULLS LAST, c.id DESC
                LIMIT 3
            `, customerParams),
            pool.query(`
                SELECT l.id, l.client_name, l.phone, l.instagram, COALESCE(l.pipeline_stage, 'new') AS pipeline_stage
                FROM leads l
                WHERE COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
                  AND l.archived_at IS NULL
                  AND l.id <> $4
                  AND COALESCE(l.pipeline_stage, 'new') IN ${LEAD_OPEN_STAGES_SQL}
                  AND (
                      ($2 <> '' AND ${normalizedPhoneSql('l.phone')} = $2)
                      OR ($3 <> '' AND lower(regexp_replace(COALESCE(l.instagram, ''), '^@+', '', 'g')) = $3)
                  )
                ORDER BY l.updated_at DESC NULLS LAST, l.id DESC
                LIMIT 3
            `, leadParams)
        ]);
        res.json({
            success: true,
            customers: customers.rows.map(row => ({ id: row.id, name: row.name, phone: row.phone, instagram: row.instagram })),
            leads: leads.rows.map(row => ({ id: row.id, clientName: row.client_name, phone: row.phone, instagram: row.instagram, pipelineStage: row.pipeline_stage }))
        });
    } catch (err) {
        log.error('POST /leads/contact-matches error', err);
        res.status(500).json({ success: false, error: 'Не вдалося перевірити контакт' });
    }
});

// POST /api/leads/:id/interactions — quick note or call log from the workspace
router.post('/:id/interactions', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const leadId = parseInt(req.params.id, 10);
        if (!Number.isInteger(leadId) || leadId <= 0) {
            return res.status(400).json({ success: false, error: 'Некоректний ID ліда' });
        }
        const type = LEAD_QUICK_NOTE_TYPES.has(req.body?.type) ? req.body.type : 'note';
        const text = cleanText(req.body?.text);
        if (!text) {
            return res.status(400).json({ success: false, error: 'Напишіть текст нотатки' });
        }
        if (text.length > LEAD_QUICK_NOTE_MAX_LENGTH) {
            return res.status(400).json({ success: false, error: `Нотатка — до ${LEAD_QUICK_NOTE_MAX_LENGTH} символів` });
        }
        const requestId = req.body?.requestId;
        if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId))) {
            return res.status(400).json({ success: false, error: 'Некоректний ідентифікатор нотатки' });
        }
        const userId = req.user?.id || null;
        const result = await withLeadPatchGuardedTransaction(async client => {
            // Serialize writes on this lead. A retry waiting for the first commit
            // must read its receipt in a separate statement after acquiring the lock.
            const lead = await client.query(
                `SELECT id, archived_at FROM leads
                 WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                 FOR UPDATE`,
                [leadId, businessContext]
            );
            if (!lead.rows.length) return { status: 404, error: 'Лід не знайдено' };
            if (lead.rows[0].archived_at) {
                return { status: 409, code: 'lead_archived', error: 'Спочатку відновіть лід з архіву' };
            }
            const details = { source: 'leads.workspace_quick_note' };
            if (requestId) {
                const prior = await client.query(`
                    SELECT id, lead_id, user_id, type, summary, details, follow_up_date, follow_up_done, created_at
                    FROM lead_interactions
                    WHERE lead_id = $1 AND user_id IS NOT DISTINCT FROM $2
                      AND details->>'source' = 'leads.workspace_quick_note'
                      AND details->>'businessContext' = $3 AND details->>'requestId' = $4
                    LIMIT 1
                `, [leadId, userId, businessContext, requestId]);
                const saved = prior.rows[0];
                if (saved) {
                    if (saved.type !== type || saved.summary !== text) {
                        return { status: 409, code: 'note_request_conflict', error: 'З цим ідентифікатором уже збережено іншу нотатку' };
                    }
                    return { interaction: saved, replayed: true };
                }
                details.businessContext = businessContext;
                details.requestId = requestId;
            }
            const inserted = await client.query(`
                INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
                VALUES ($1, $2, $3, $4, $5::jsonb, statement_timestamp())
                RETURNING id, lead_id, user_id, type, summary, details, follow_up_date, follow_up_done, created_at
            `, [leadId, userId, type, text, JSON.stringify(details)]);
            if (!inserted.rows[0]) throw new Error('Lead interaction was not inserted');
            // EG-L02: internal notes and replays do not record another contact.
            if (type === 'call') {
                const updated = await client.query(
                    `UPDATE leads SET last_contact_at = statement_timestamp()
                     WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
                    [leadId, businessContext]
                );
                if (updated.rowCount !== 1) throw new Error('Lead contact time was not updated');
            }
            return { interaction: inserted.rows[0] };
        });
        if (result.status) {
            const { status, ...failure } = result;
            return res.status(status).json({ success: false, ...failure });
        }
        if (!result.replayed) log.info('Lead quick note saved', { leadId, type });
        res.json({ success: true, interaction: { ...result.interaction, manager_name: req.user?.name || null } });
    } catch (err) {
        log.error('POST /leads/:id/interactions error', { code: err.code });
        res.status(500).json({ success: false, error: 'Не вдалося зберегти нотатку' });
    }
});

// GET /api/leads/new-count — count new leads (for sidebar badge)
router.get('/new-count', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const r = await pool.query(
            `SELECT COUNT(*)::int AS count
             FROM leads
             WHERE COALESCE(pipeline_stage, 'new') = 'new'
               AND archived_at IS NULL
               AND COALESCE(lead_type, 'quality') = 'quality'
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`,
            [businessContext]
        );
        res.json({ count: r.rows[0].count });
    } catch (err) { res.json({ count: 0 }); }
});

module.exports = router;
