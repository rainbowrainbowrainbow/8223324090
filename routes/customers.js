/**
 * routes/customers.js — CRM Customer CRUD + search + filters + RFM + export
 * v15.1: Phase 2 — filters, RFM analytics, CSV export, certificate link
 * v20.9.12: legacy remote customers path retired; customers use Postgres.
 * v30.4.0: Tags, duplicates, merge, LTV, journey, communications, NPS, vCard, bulk
 */
const router = require('express').Router();
const { pool } = require('../db');
const { BUSINESS_CERTIFICATE_FILTER } = require('../services/certificateQa');
const { createLogger } = require('../utils/logger');
const { exportLimiter } = require('../middleware/rateLimit');
const { authenticateToken, canUseAction, requireAction, requirePageCapability } = require('../middleware/auth');
const { getCustomerCommunicationContext, getCustomerOmniSummaries } = require('../services/customerCommunicationHub');
const { buildCustomerSearchQuery, customerTextSearchSql } = require('../services/customerSearchQuery');
const { normalizePhone } = require('../services/phone');
const { escapeCsvCell } = require('../services/csvCell');
const validateCustomerChannels = require('../services/customerChannelValidation');
const { daysUntilBirthdaySql, validateGreetingTemplate, greetingTiming } = require('../services/birthdayDates');
const {
    CustomerDuplicateError,
    dismissCustomerDuplicate,
    findCustomerDuplicates,
    parseDuplicatesPage,
    restoreCustomerDuplicate
} = require('../services/customerDuplicates');
const {
    isSourceAvailableForBusiness,
    resolveSourceKey,
    sourceCatalogForBusiness,
    sourceEntry,
    validateSourceInput
} = require('../services/sourceCatalog');
const { buildScopedBookingAggregateSql: scopedBookingAggregateSql, customerMetricsProjectionSql,
    mapCustomerBookingMetrics, loadCustomerBookingMetricRows, calculateRFMScores, customerMetricsDate } = require('../services/customerBookingMetrics');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { installRevenueResponseShaper } = require('../services/revenueAccessPolicy');
const { syncBirthdayTagsForCustomer } = require('../services/customerBirthdayTags');
const multer = require('multer');
const {
    VCF_MAX_BYTES,
    VcfImportError,
    commitVcfImport,
    isVcfImportEnabled,
    previewVcfImport,
    vcfTextFromRequest
} = require('../services/customerVcfImport');
const { CustomerMergeError, isCustomerMergeApplyEnabled, mergeCustomers, previewCustomerMerge } = require('../services/customerMerge');
const { buildRepeatSalesQueries, mapRepeatSalesRow, mapRepeatSalesCounts } = require('../services/customerRepeatSales');
const {
    BIRTHDAY_SYSTEM_TAG_KEYS, BIRTHDAY_TAG_LABELS, birthdaySystemTag, birthdayChildrenSql,
    activeBirthdayChildSql, customerBirthdayTagFilterSql, selectedBirthdayChildren, currentCustomerBirthdayTags
} = require('../services/customerBirthdaySegments');
const {
    CustomerChildrenError,
    normalizeChildInput,
    validateChildBirthday,
    assertNoNewFutureBirthday,
    replaceCustomerChildren,
    listCustomerChildren,
    buildCustomerChildrenProjection,
    buildLegacyChildSnapshot,
    customerChildrenNameDisplay,
    customerChildrenBirthdayDisplay,
    firstCustomerChild,
    mapCustomerChildRow,
    isCustomerChildrenStorageMissing
} = require('../services/customerChildren');
const {
    DEFAULT_BUSINESS_CONTEXT,
    businessContextFromRequest,
    requireBusinessContext,
    pushBusinessContextCondition,
    pushBusinessScopeCondition,
    resolveBusinessScope,
    requireBusinessScope,
    requireWritableBusinessScope
} = require('../services/businessContext');
const {
    normalizeCustomerSource,
    getCustomerSourceLabel,
    customerSourceSqlExpression
} = require('../services/customerSource');

const {
    activeRecordSql,
    archiveRecord,
    archiveResponse,
    archiveViewSql,
    parseArchiveView,
    restoreRecord
} = require('../services/recordArchive');

const log = createLogger('Customers');

// All customer routes require authentication
router.use(authenticateToken);
router.use(requirePageCapability('/customers'));
// A customer card in the chat follows every save.
router.use(require('../services/chatCards/records').announceSaved('customer'));
router.use((req, res, next) => installRevenueResponseShaper(
    req,
    res,
    next,
    canUseAction(req.user, 'view_revenue')
));
// v40: Validate :id param is numeric
router.param('id', (req, res, next, val) => { if (val && !/^\d+$/.test(val)) return res.status(400).json({ error: 'Invalid ID format' }); next(); });
const requireDataExport = requireAction('export_data');
function requireChildrenReviewExport(req, res, next) {
    if (String(req.query?.format || '').toLowerCase() !== 'csv') return next();
    return requireDataExport(req, res, next);
}


// v30.4: Predefined tag templates
const PREDEFINED_TAGS = [
    { tag: 'VIP', color: '#F59E0B' },
    { tag: 'Проблемний', color: '#EF4444' },
    { tag: 'Корпорат', color: '#3B82F6' },
    { tag: 'Рекомендація', color: '#10B981' },
    { tag: 'Постійний', color: '#8B5CF6' }
];
const CUSTOMER_TAG_MAX_LENGTH = 60;
const CUSTOMER_TAG_MAX_COUNT = 20;

function customerTagColor(tag, color) {
    return cleanText(color) || PREDEFINED_TAGS.find(item => item.tag === tag)?.color || '#6B7280';
}

function normalizeCustomerTagsPayload(tags) {
    if (!Array.isArray(tags)) return [];
    const byTag = new Map();
    tags.forEach(item => {
        const tag = cleanText(typeof item === 'string' ? item : item?.tag)?.slice(0, CUSTOMER_TAG_MAX_LENGTH);
        if (!tag) return;
        byTag.set(tag, {
            tag,
            color: customerTagColor(tag, typeof item === 'object' ? item?.color : null)
        });
    });
    return [...byTag.values()].slice(0, CUSTOMER_TAG_MAX_COUNT);
}

function cleanText(value) {
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text || null;
}

const SOCIAL_IDENTITY_CHANNELS = new Set(['telegram', 'instagram', 'facebook', 'whatsapp', 'viber', 'tiktok', 'phone', 'email', 'site', 'other']);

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

function normalizeSocialIdentities(value, fallback = {}) {
    const rawItems = parseJsonArray(value);
    const items = [];
    const seen = new Set();

    for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const channelRaw = cleanText(item.channel || item.type || item.provider);
        const channel = channelRaw && SOCIAL_IDENTITY_CHANNELS.has(channelRaw.toLowerCase())
            ? channelRaw.toLowerCase()
            : 'other';
        const handle = cleanText(item.handle || item.username || item.value || item.phone || item.email);
        const externalId = cleanText(item.externalId || item.external_id);
        const url = cleanText(item.url || item.href);
        if (!handle && !externalId && !url) continue;
        const normalizedHandle = channel === 'instagram' && handle ? handle.replace(/^@+/, '') : handle;
        const key = `${channel}:${String(normalizedHandle || externalId || url).toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
            channel,
            handle: normalizedHandle,
            externalId,
            url,
            notes: cleanText(item.notes),
            source: cleanText(item.source) || 'operator'
        });
        if (items.length >= 12) break;
    }

    const legacyInstagram = cleanText(fallback.instagram)?.replace(/^@+/, '');
    if (legacyInstagram && !seen.has(`instagram:${legacyInstagram.toLowerCase()}`)) {
        items.unshift({
            channel: 'instagram',
            handle: legacyInstagram,
            externalId: null,
            url: null,
            notes: null,
            source: 'legacy_primary'
        });
    }

    return items;
}

function formatSocialIdentities(value, fallback = {}) {
    return normalizeSocialIdentities(value, fallback)
        .map(identity => {
            const label = identity.channel === 'instagram' && identity.handle
                ? `@${identity.handle}`
                : (identity.handle || identity.externalId || identity.url || '');
            return [identity.channel, label].filter(Boolean).join(': ');
        })
        .filter(Boolean)
        .join(' | ');
}

function normalizeCustomerChildrenPayload(body = {}) {
    const childrenProvided = Object.prototype.hasOwnProperty.call(body, 'children');
    const legacyChildName = cleanText(body.childName ?? body.child_name);
    const rawLegacyBirthday = cleanText(body.childBirthday ?? body.child_birthday);
    let legacyBirthday = null;
    let children = [];

    try {
        legacyBirthday = validateChildBirthday(rawLegacyBirthday, 'childBirthday');
        if (childrenProvided) {
            if (!Array.isArray(body.children)) return { error: 'children must be an array' };
            children = body.children
                .map((child, index) => {
                    const row = normalizeChildInput(child, index, { requireName: true });
                    // The row id lets an edit update the same record instead of recreating it.
                    return row && { ...row, id: child.id };
                })
                .filter(Boolean);
        }
    } catch (err) {
        if (err instanceof CustomerChildrenError) {
            return { error: err.message, code: err.code, details: err.details };
        }
        throw err;
    }

    const childFieldsProvided = ['children', 'childName', 'child_name', 'childBirthday', 'child_birthday']
        .some(field => Object.prototype.hasOwnProperty.call(body, field));
    const canonicalSnapshot = buildLegacyChildSnapshot(children);
    const legacySnapshot = buildLegacyChildSnapshot([], {
        childName: legacyChildName,
        childBirthday: legacyBirthday
    });
    return {
        childrenProvided,
        childFieldsProvided,
        children: childrenProvided
            ? children
            : buildCustomerChildrenProjection({
                childName: legacyChildName,
                childBirthday: legacyBirthday
            }, []),
        childNameSnapshot: childrenProvided ? canonicalSnapshot.childName : legacySnapshot.childName,
        childBirthdaySnapshot: childrenProvided ? canonicalSnapshot.childBirthday : legacySnapshot.childBirthday
    };
}

/**
 * X-01/R10: leave an untouched phone exactly as stored, even on a legacy
 * record. Only a new or changed value must normalize to a valid E.164 number.
 */
function normalizeCustomerPhoneInput(rawPhone, storedPhone = null) {
    if (rawPhone === undefined) return { phone: storedPhone };
    const invalid = { error: 'Перевірте номер телефону з кодом оператора або міжнародним кодом країни.', code: 'invalid_phone' };
    if (rawPhone !== null && typeof rawPhone !== 'string' && !Number.isSafeInteger(rawPhone)) return invalid;
    const phone = cleanText(rawPhone);
    if (phone === cleanText(storedPhone)) return { phone: storedPhone };
    if (!phone) return { phone: null };
    const normalized = normalizePhone(phone);
    return normalized.valid ? { phone: normalized.e164 } : invalid;
}

function normalizeCustomerContacts(body, storedPhone) {
    const phoneInput = normalizeCustomerPhoneInput(body.phone, storedPhone);
    if (phoneInput.error) return phoneInput;
    const channelError = validateCustomerChannels(parseJsonArray(body.socialIdentities ?? body.social_identities), phoneInput.phone);
    return channelError ? { error: channelError, code: 'invalid_contact' } : phoneInput;
}

/**
 * X-09: the source must come from the shared catalog for this business.
 * Edits may keep a non-selectable system source (lead, booking, legacy).
 */
function validateCustomerSourceInput(rawSource, { businessContext, isCreate = false } = {}) {
    const checked = validateSourceInput(rawSource, { businessContext });
    if (checked.ok || isCreate || checked.code !== 'source_not_allowed') return checked;
    const key = resolveSourceKey(rawSource);
    return isSourceAvailableForBusiness(sourceEntry(key), businessContext) ? { ok: true, key } : checked;
}

function normalizeCustomerPayload(body = {}, { businessContext = DEFAULT_BUSINESS_CONTEXT, isCreate = false } = {}) {
    const name = cleanText(body.name);
    const childBirthday = cleanText(body.childBirthday ?? body.child_birthday);
    const tagsProvided = Object.prototype.hasOwnProperty.call(body, 'tags');
    const childrenMeta = normalizeCustomerChildrenPayload(body);
    if (childrenMeta.error) return childrenMeta;
    if (childBirthday && !/^\d{4}-\d{2}-\d{2}$/.test(childBirthday)) {
        return { error: 'Дата народження має бути у форматі YYYY-MM-DD' };
    }
    // Updates compare against the current row inside the write transaction.
    const phoneInput = isCreate ? normalizeCustomerContacts(body) : {};
    if (phoneInput.error) return phoneInput;
    const sourceCheck = validateCustomerSourceInput(body.source, { businessContext, isCreate });
    if (!sourceCheck.ok) return { error: sourceCheck.error, code: sourceCheck.code };
    return {
        name,
        phone: phoneInput.phone,
        instagram: cleanText(body.instagram)?.replace(/^@+/, '') || null,
        childName: childrenMeta.childNameSnapshot,
        childBirthday: childrenMeta.childBirthdaySnapshot,
        childrenProvided: childrenMeta.childrenProvided,
        childFieldsProvided: childrenMeta.childFieldsProvided,
        children: childrenMeta.children,
        source: normalizeCustomerSource(body.source),
        notes: cleanText(body.notes),
        socialIdentities: normalizeSocialIdentities(
            body.socialIdentities ?? body.social_identities,
            { instagram: body.instagram }
        ),
        tagsProvided,
        tags: tagsProvided ? normalizeCustomerTagsPayload(body.tags) : []
    };
}

async function saveCustomerChildrenFromCustomerApi(customerId, input, businessContext, sourceAction, client) {
    // A form without child fields (Maysternya) says nothing about children: keep them.
    if (!input.childFieldsProvided) {
        return listCustomerChildren(customerId, businessContext, { client });
    }

    if (input.childrenProvided) {
        return replaceCustomerChildren(
            customerId,
            input.children,
            businessContext,
            {
                sourceKind: 'customer_api',
                source: sourceAction,
                copyRule: 'explicit_children_payload',
                requireName: true,
                replaceAllForCustomer: true
            },
            { client }
        );
    }

    const existingChildren = await listCustomerChildren(customerId, businessContext, { client });
    if (existingChildren.some(child => child.sourceKind === 'customer_api')) {
        return existingChildren;
    }

    return replaceCustomerChildren(
        customerId,
        input.children,
        businessContext,
        {
            sourceKind: 'legacy_customer_child',
            source: sourceAction,
            copyRule: 'legacy_customer_fields_payload',
            requireName: false,
            replaceAllForCustomer: false
        },
        { client }
    );
}

function requestBusinessContext(req) {
    return businessContextFromRequest(req);
}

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
    const businessContext = requestBusinessContext(req);
    if (!requireBusinessContext(req, res, businessContext)) return null;
    return businessContext;
}

function ensureBusinessScope(req, res) {
    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return null;
    return scope;
}

function customerContextCondition(params, businessContext, alias = '') {
    return pushBusinessContextCondition(params, businessContext || DEFAULT_BUSINESS_CONTEXT, alias);
}

const CUSTOMER_ARCHIVED_ERROR = 'Клієнт в архіві. Спершу відновіть його.';

async function isCustomerArchived(id, businessContext, queryable = pool) {
    const result = await queryable.query(
        `SELECT 1 FROM customers
          WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
            AND archived_at IS NOT NULL
          LIMIT 1`,
        [parseInt(id, 10), businessContext || DEFAULT_BUSINESS_CONTEXT]
    );
    return result.rows.length > 0;
}

// X-11: listing reads (lists, counters, exports, audiences) skip archived customers.
function activeCustomerContextCondition(params, businessContext, alias = '') {
    return `(${customerContextCondition(params, businessContext, alias)} AND ${activeRecordSql(alias)})`;
}

function customerScopeCondition(params, businessScope, alias = '') {
    return pushBusinessScopeCondition(params, businessScope || DEFAULT_BUSINESS_CONTEXT, alias);
}

function parseCustomerVisitBound(value) {
    if (value === undefined || value === null || value === '') return null;
    const parsed = parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

const CUSTOMER_LIST_PAGE_DEFAULT = 200;
const CUSTOMER_LIST_PAGE_MAX = 500;

// C-20: page size for RFM and birthday lists (?limit=&offset=).
function parseCustomerListPage(query = {}) {
    const limit = Number.parseInt(query.limit, 10);
    const offset = Number.parseInt(query.offset, 10);
    return {
        limit: Number.isInteger(limit) ? Math.min(CUSTOMER_LIST_PAGE_MAX, Math.max(1, limit)) : CUSTOMER_LIST_PAGE_DEFAULT,
        offset: Number.isInteger(offset) ? Math.max(0, offset) : 0
    };
}

function customerVisitDate(value) {
    if (value === undefined) return '';
    if (typeof value !== 'string') return null;
    const text = value.trim();
    if (!text) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || text.startsWith('0000-')) return null;
    const date = new Date(text + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === text ? text : null;
}

let customerSocialIdentitiesColumnReady = false;

function isMissingCustomerSocialIdentitiesColumnError(err) {
    const message = [
        err?.message,
        err?.details,
        err?.hint,
        err?.code
    ].filter(Boolean).join(' ');
    return err?.code === '42703'
        || (/social_identities/i.test(message) && /(column|does not exist|could not find)/i.test(message));
}

function isCustomerSocialIdentitiesStorageError(err) {
    if (isMissingCustomerSocialIdentitiesColumnError(err)) return true;
    const message = [
        err?.message,
        err?.details,
        err?.hint,
        err?.code
    ].filter(Boolean).join(' ');
    return /social_identities/i.test(message)
        && /(jsonb|json|type|cast|malformed|invalid input|expression)/i.test(message);
}

function isCustomerDuplicateError(err) {
    const message = [
        err?.message,
        err?.details,
        err?.hint,
        err?.code
    ].filter(Boolean).join(' ');
    return err?.code === '23505'
        || /duplicate key|unique constraint|already exists|violates unique|duplicate value/i.test(message);
}

function sendCustomerDuplicateResponse(res) {
    return res.status(409).json({
        success: false,
        code: 'customer_duplicate',
        error: 'Клієнт з таким телефоном або Instagram вже існує'
    });
}

function omitCustomerSocialIdentities(payload) {
    const legacyPayload = { ...payload };
    delete legacyPayload.social_identities;
    return legacyPayload;
}

async function ensureCustomerSocialIdentitiesColumn() {
    if (customerSocialIdentitiesColumnReady) return true;
    try {
        await pool.query(`
            ALTER TABLE customers
            ADD COLUMN IF NOT EXISTS social_identities JSONB NOT NULL DEFAULT '[]'::jsonb
        `);
        await pool.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conname = 'customers_social_identities_array_check'
                ) THEN
                    ALTER TABLE customers
                    ADD CONSTRAINT customers_social_identities_array_check
                    CHECK (jsonb_typeof(social_identities) = 'array');
                END IF;
            END $$;
        `);
        customerSocialIdentitiesColumnReady = true;
        return true;
    } catch (err) {
        log.warn('Unable to ensure customers.social_identities column before write', { error: err.message });
        return false;
    }
}

async function canSearchCustomerSocialIdentities() {
    return await ensureCustomerSocialIdentitiesColumn();
}

async function insertCustomerPg(input, queryable = pool) {
    const params = [
        input.businessContext || DEFAULT_BUSINESS_CONTEXT,
        input.name,
        input.phone,
        input.instagram,
        input.childName,
        input.childBirthday,
        input.source,
        input.notes,
        JSON.stringify(input.socialIdentities)
    ];

    try {
        await ensureCustomerSocialIdentitiesColumn();
        return await queryable.query(
            `INSERT INTO customers (business_context, name, phone, instagram, child_name, child_birthday, source, notes, social_identities)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) RETURNING *`,
            params
        );
    } catch (err) {
        if (!isCustomerSocialIdentitiesStorageError(err)) throw err;
        log.warn('customers.social_identities unavailable during create; retrying legacy customer insert', { error: err.message });
        return queryable.query(
            `INSERT INTO customers (business_context, name, phone, instagram, child_name, child_birthday, source, notes)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
            params.slice(0, 8)
        );
    }
}

async function updateCustomerPg(id, input, queryable = pool) {
    const params = [
        input.name,
        input.phone,
        input.instagram,
        input.childName,
        input.childBirthday,
        input.source,
        input.notes,
        JSON.stringify(input.socialIdentities),
        parseInt(id),
        input.businessContext || DEFAULT_BUSINESS_CONTEXT
    ];
    // Without child fields in the request the stored child snapshot stays as it is.
    const childSql = input.childFieldsProvided
        ? 'child_name=$4, child_birthday=$5'
        : 'child_name=COALESCE($4, child_name), child_birthday=COALESCE($5, child_birthday)';

    try {
        return await queryable.query(
            `UPDATE customers SET name=$1, phone=$2, instagram=$3, ${childSql},
             source=$6, notes=$7, social_identities=$8::jsonb, updated_at=NOW()
             WHERE id=$9 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $10
               AND archived_at IS NULL RETURNING *`,
            params
        );
    } catch (err) {
        if (!isCustomerSocialIdentitiesStorageError(err)) throw err;
        log.warn('customers.social_identities unavailable during update; retrying legacy customer update', { error: err.message });
        return queryable.query(
            `UPDATE customers SET name=$1, phone=$2, instagram=$3, ${childSql},
             source=$6, notes=$7, updated_at=NOW()
             WHERE id=$8 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $9
               AND archived_at IS NULL RETURNING *`,
            [...params.slice(0, 7), parseInt(id), input.businessContext || DEFAULT_BUSINESS_CONTEXT]
        );
    }
}

let customerTagColumnCapabilities = null;
let birthdayTagSchemaWarningLogged = false;

async function getCustomerTagColumnCapabilities(queryable = pool) {
    if (customerTagColumnCapabilities) return customerTagColumnCapabilities;
    try {
        const result = await queryable.query(
            `SELECT column_name
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'customer_tags'
               AND column_name IN ('source', 'system_key', 'updated_at')`
        );
        const columns = new Set(result.rows.map(row => row.column_name));
        customerTagColumnCapabilities = {
            hasSource: columns.has('source'),
            hasSystemKey: columns.has('system_key'),
            hasUpdatedAt: columns.has('updated_at')
        };
    } catch (err) {
        log.warn('Unable to inspect customer_tags columns; treating tags as manual-only', { error: err.message });
        customerTagColumnCapabilities = { hasSource: false, hasSystemKey: false, hasUpdatedAt: false };
    }
    return customerTagColumnCapabilities;
}

function manualCustomerTagCondition(caps, qualifier = '') {
    const conditions = [];
    const q = qualifier ? `${qualifier}.` : '';
    if (caps?.hasSource) conditions.push(`COALESCE(${q}source, 'manual') = 'manual'`);
    if (caps?.hasSystemKey) conditions.push(`${q}system_key IS NULL`);
    return conditions.length ? conditions.join(' AND ') : 'TRUE';
}

async function syncManualCustomerTags(queryable, customerId, tags, userId) {
    if (!Array.isArray(tags)) return;
    const caps = await getCustomerTagColumnCapabilities(queryable);
    const manualOnly = manualCustomerTagCondition(caps);
    const normalizedTags = normalizeCustomerTagsPayload(tags);
    const tagNames = normalizedTags.map(item => item.tag);
    await queryable.query(
        `DELETE FROM customer_tags
         WHERE customer_id = $1
           AND ${manualOnly}
           AND NOT (tag = ANY($2::text[]))`,
        [customerId, tagNames]
    );
    for (const item of normalizedTags) {
        const columns = ['customer_id', 'tag', 'color', 'created_by'];
        const values = ['$1', '$2', '$3', '$4'];
        const params = [customerId, item.tag, item.color, userId || null];
        if (caps.hasSource) {
            columns.push('source');
            values.push(`$${values.length + 1}`);
            params.push('manual');
        }
        await queryable.query(
            `INSERT INTO customer_tags (${columns.join(', ')})
             VALUES (${values.join(', ')})
             ON CONFLICT (customer_id, tag) DO UPDATE SET color = EXCLUDED.color
             WHERE ${manualCustomerTagCondition(caps, 'customer_tags')}`,
            params
        );
    }
}

async function syncBirthdayTagsAfterCustomerSave(queryable, customerId, userId) {
    const caps = await getCustomerTagColumnCapabilities(queryable);
    if (!caps.hasSource || !caps.hasSystemKey || !caps.hasUpdatedAt) {
        if (!birthdayTagSchemaWarningLogged) {
            birthdayTagSchemaWarningLogged = true;
            log.warn('Skipping birthday system tag sync until customer_tags system columns are available', {
                customerId,
                hasSource: caps.hasSource,
                hasSystemKey: caps.hasSystemKey,
                hasUpdatedAt: caps.hasUpdatedAt
            });
        }
        return { skipped: true, reason: 'customer_tags_system_columns_missing' };
    }
    return syncBirthdayTagsForCustomer(queryable, customerId, { userId });
}

function customerTagSelectFields(caps, qualifier = '') {
    const q = qualifier ? `${qualifier}.` : '';
    return [
        `${q}id`,
        `${q}customer_id`,
        `${q}tag`,
        `${q}color`,
        caps?.hasSource ? `${q}source` : `'manual' AS source`,
        caps?.hasSystemKey ? `${q}system_key` : `NULL AS system_key`
    ].join(', ');
}

function mapCustomerTagRow(row) {
    return {
        id: row.id,
        customer_id: row.customer_id,
        customerId: row.customer_id,
        tag: row.tag,
        color: row.color,
        source: row.source || 'manual',
        systemKey: row.system_key || null
    };
}

async function getCustomerTagsPg(queryable, customerId) {
    const caps = await getCustomerTagColumnCapabilities(queryable);
    const result = await queryable.query(
        `SELECT ${customerTagSelectFields(caps)}
         FROM customer_tags
         WHERE customer_id = $1
         ORDER BY tag ASC`,
        [customerId]
    );
    return result.rows.map(mapCustomerTagRow);
}

async function withCustomerBookingMetrics(row, req, queryable = pool) {
    const metrics = await loadCustomerBookingMetricRows(queryable, [Number(row.id)], req.user, row.business_context || DEFAULT_BUSINESS_CONTEXT);
    return { ...row, ...metrics.get(Number(row.id)) };
}

async function loadCustomerChildrenMap(customerIds = [], businessContext = null, options = {}) {
    const ids = Array.from(new Set((Array.isArray(customerIds) ? customerIds : [])
        .map(id => Number.parseInt(id, 10))
        .filter(id => Number.isInteger(id) && id > 0)));
    if (!ids.length) return new Map();

    const params = [ids];
    const contextSql = businessContext
        ? `AND business_context = $${params.push(businessContext)}`
        : '';

    try {
        const result = await (options.queryable || pool).query(
            `SELECT id, business_context, customer_id, lead_id, booking_id, name, birthday,
                    age_snapshot, note, source_kind, source_payload, sort_order,
                    dietary_tags, dietary_note, created_at, updated_at
             FROM customer_children
             WHERE customer_id = ANY($1::int[])
               ${contextSql}
               AND EXISTS (
                   SELECT 1 FROM customers c
                   WHERE c.id = customer_children.customer_id
                     AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = customer_children.business_context
               )
             ORDER BY customer_id ASC, sort_order ASC, id ASC`,
            params
        );
        const map = new Map();
        for (const row of result.rows || []) {
            const key = Number(row.customer_id);
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(row);
        }
        return map;
    } catch (err) {
        if (isCustomerChildrenStorageMissing(err)) return new Map();
        throw err;
    }
}

function applyCustomerChildrenProjection(customer, childRows = []) {
    const projection = buildCustomerChildrenProjection(customer, childRows);
    const primary = firstCustomerChild(projection);
    customer.children = projection;
    customer.childName = primary?.name || null;
    customer.childBirthday = primary?.birthday || null;
    customer.childNameDisplay = customerChildrenNameDisplay(projection) || null;
    customer.childBirthdayDisplay = customerChildrenBirthdayDisplay(projection) || null;
    return customer;
}

function customerChildReviewActiveSql(alias = 'cc') {
    return activeBirthdayChildSql(alias);
}

function customerChildReviewCandidateSql(alias = 'cc') {
    return `(
        ${alias}.birthday > (NOW() AT TIME ZONE 'Europe/Kyiv')::date OR
        ${alias}.source_payload->>'needs_review' = 'true'
        OR ${alias}.source_payload #>> '{manual_review,needs_review}' = 'true'
        OR ${alias}.source_payload->>'age_snapshot_from_name' = 'true'
        OR ${alias}.source_payload->>'birthday_rejected' = 'true'
        OR (
            ${alias}.source_kind = 'legacy_customer_child'
            AND ${alias}.birthday IS NULL
        )
        OR COALESCE(${alias}.source_payload->'source_columns'->>'child_name', ${alias}.name, '') ~ '[,;\\n\\r]'
        OR ${customerChildNumericNameSql(alias)}
    )`;
}

// A child "name" made only of digits (for example a phone or an age) needs a person to fix it.
function customerChildNumericNameSql(alias = 'cc') {
    return `BTRIM(COALESCE(${alias}.name, '')) ~ '^[0-9[:space:].,-]+$'`;
}

function customerChildReviewIssueCodesSql(alias = 'cc') {
    return `ARRAY_REMOVE(ARRAY[
        CASE WHEN ${alias}.birthday > (NOW() AT TIME ZONE 'Europe/Kyiv')::date THEN 'birthday_future' END,
        CASE
            WHEN ${alias}.source_payload->>'needs_review' = 'true'
              OR ${alias}.source_payload #>> '{manual_review,needs_review}' = 'true'
            THEN 'needs_review'
        END,
        CASE WHEN ${alias}.source_payload->>'age_snapshot_from_name' = 'true' THEN 'suspected_age_in_name' END,
        CASE WHEN ${alias}.source_payload->>'birthday_rejected' = 'true' THEN 'birthday_rejected' END,
        CASE
            WHEN ${alias}.source_kind = 'legacy_customer_child' AND ${alias}.birthday IS NULL
            THEN 'birthday_missing'
        END,
        CASE
            WHEN COALESCE(${alias}.source_payload->'source_columns'->>'child_name', ${alias}.name, '') ~ '[,;\\n\\r]'
            THEN 'suspected_multi_child_text'
        END,
        CASE WHEN ${customerChildNumericNameSql(alias)} THEN 'numeric_name' END
    ], NULL)`;
}

function mapCustomerChildReviewSource(row = {}) {
    const child = mapCustomerChildRow(row);
    const sourceColumns = child.sourcePayload?.source_columns || child.sourcePayload?.sourceColumns || {};
    return {
        ...child,
        issueCodes: Array.isArray(row.issue_codes) ? row.issue_codes : [],
        originalText: sourceColumns.child_name ?? child.sourcePayload?.child_name ?? child.name ?? null,
        originalBirthday: sourceColumns.child_birthday ?? child.sourcePayload?.child_birthday ?? child.birthday ?? null,
        originalSourceTable: child.sourcePayload?.source_table || null,
        copyRule: child.sourcePayload?.copy_rule || null
    };
}

function groupCustomerChildReviewRows(rows = []) {
    const grouped = new Map();
    for (const row of rows) {
        const customerId = Number(row.customer_id);
        if (!grouped.has(customerId)) {
            grouped.set(customerId, {
                customerId,
                businessContext: row.customer_business_context || row.business_context || DEFAULT_BUSINESS_CONTEXT,
                name: row.customer_name || null,
                phone: row.customer_phone || null,
                instagram: row.customer_instagram || null,
                childName: row.customer_child_name || null,
                childBirthday: row.customer_child_birthday || null,
                sources: []
            });
        }
        grouped.get(customerId).sources.push(mapCustomerChildReviewSource(row));
    }
    return Array.from(grouped.values()).map(item => ({
        ...item,
        issueCodes: Array.from(new Set(item.sources.flatMap(source => source.issueCodes || []))),
        sourceChildIds: item.sources.map(source => source.id).filter(Boolean)
    }));
}

function csvCell(value) {
    const raw = Array.isArray(value) ? value.join('|') : String(value ?? '');
    // C-17: same formula guard as the customer CSV export.
    const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${text.replace(/"/g, '""')}"`;
}

function customerChildrenReviewCsv(items = []) {
    const headers = [
        'customer_id',
        'business_context',
        'customer_name',
        'phone',
        'instagram',
        'source_child_id',
        'issue_codes',
        'original_text',
        'original_birthday',
        'current_name',
        'current_birthday',
        'age_snapshot',
        'source_kind',
        'source_payload_json'
    ];
    const rows = [];
    for (const item of items) {
        for (const source of item.sources || []) {
            rows.push([
                item.customerId,
                item.businessContext,
                item.name,
                item.phone,
                item.instagram,
                source.id,
                source.issueCodes || [],
                source.originalText,
                source.originalBirthday,
                source.name,
                source.birthday,
                source.ageSnapshot,
                source.sourceKind,
                JSON.stringify(source.sourcePayload || {})
            ]);
        }
    }
    return [headers, ...rows].map(row => row.map(csvCell).join(',')).join('\n') + '\n';
}

async function queryUpcomingBirthdayRows(businessContext, days) {
    // C-20: filter in SQL (bounded integer, inlined) instead of loading every birthday.
    const windowDays = Math.min(366, Math.max(0, Number.parseInt(days, 10) || 0));
    const params = [];
    const contextSql = activeCustomerContextCondition(params, businessContext, 'c');
    const birthdaySourceSql = `
        WITH birthday_sources AS (
            SELECT c.id, c.name AS parent_name, c.phone,
                   cc.name AS child_name, cc.birthday AS child_birthday
              FROM customers c
              JOIN customer_children cc
                ON cc.customer_id = c.id
               AND cc.business_context = COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
             WHERE cc.birthday IS NOT NULL AND cc.birthday <= (NOW() AT TIME ZONE 'Europe/Kyiv')::date
               AND ${contextSql}
            UNION ALL
            SELECT c.id, c.name AS parent_name, c.phone,
                   c.child_name, c.child_birthday
              FROM customers c
             WHERE c.child_birthday IS NOT NULL AND c.child_birthday <= (NOW() AT TIME ZONE 'Europe/Kyiv')::date
               AND ${contextSql}
               AND NOT EXISTS (
                   SELECT 1
                     FROM customer_children cc_existing
                    WHERE cc_existing.customer_id = c.id
                      AND cc_existing.business_context = COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
                      AND cc_existing.birthday IS NOT NULL
               )
        )
        SELECT * FROM (
            SELECT *,
                   ${daysUntilBirthdaySql('child_birthday', "(NOW() AT TIME ZONE 'Europe/Kyiv')::date")} AS days_until_birthday
              FROM birthday_sources
        ) upcoming
         WHERE days_until_birthday <= ${windowDays}
         ORDER BY days_until_birthday ASC, parent_name ASC, child_name ASC
    `;

    try {
        const result = await pool.query(birthdaySourceSql, params);
        return result.rows;
    } catch (err) {
        if (!isCustomerChildrenStorageMissing(err)) throw err;
    }

    const legacyParams = [];
    const legacyContextSql = activeCustomerContextCondition(legacyParams, businessContext, 'c');
    const legacyResult = await pool.query(`
        SELECT * FROM (
            SELECT c.id, c.name AS parent_name, c.phone,
                   c.child_name, c.child_birthday,
                   ${daysUntilBirthdaySql('c.child_birthday', "(NOW() AT TIME ZONE 'Europe/Kyiv')::date")} AS days_until_birthday
            FROM customers c
            WHERE c.child_birthday IS NOT NULL AND c.child_birthday <= (NOW() AT TIME ZONE 'Europe/Kyiv')::date
              AND ${legacyContextSql}
        ) upcoming
        WHERE days_until_birthday <= ${windowDays}
        ORDER BY days_until_birthday ASC
    `, legacyParams);
    return legacyResult.rows;
}

// Children manual review: list/export ambiguous legacy child rows without changing data.
router.get('/children-review', requireAction('customers.children.review'), requireChildrenReviewExport, async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;

        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const result = await pool.query(
            `SELECT
                    c.id AS customer_id,
                    COALESCE(c.business_context, $1) AS customer_business_context,
                    c.name AS customer_name,
                    c.phone AS customer_phone,
                    c.instagram AS customer_instagram,
                    c.child_name AS customer_child_name,
                    c.child_birthday AS customer_child_birthday,
                    cc.id,
                    cc.business_context,
                    cc.customer_id,
                    cc.lead_id,
                    cc.booking_id,
                    cc.name,
                    cc.birthday,
                    cc.age_snapshot,
                    cc.note,
                    cc.source_kind,
                    cc.source_payload,
                    cc.sort_order,
                    cc.dietary_tags,
                    cc.dietary_note,
                    cc.created_at,
                    cc.updated_at,
                    ${customerChildReviewIssueCodesSql('cc')} AS issue_codes
             FROM customer_children cc
             JOIN customers c
               ON c.id = cc.customer_id
              AND COALESCE(c.business_context, $1) = cc.business_context
              AND c.archived_at IS NULL
             WHERE cc.business_context = $1
               AND ${customerChildReviewActiveSql('cc')}
               AND ${customerChildReviewCandidateSql('cc')}
             ORDER BY c.id ASC, cc.sort_order ASC, cc.id ASC
             LIMIT $2`,
            [businessContext, limit]
        );

        const items = groupCustomerChildReviewRows(result.rows);
        if (req.query.format === 'csv') {
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="customer_children_review_${new Date().toISOString().slice(0, 10)}.csv"`);
            return res.send(customerChildrenReviewCsv(items));
        }

        let total = items.length;
        if (result.rows.length === limit) {
            const totalResult = await pool.query(
                `SELECT COUNT(DISTINCT c.id)::int AS total
                 FROM customer_children cc
                 JOIN customers c
                   ON c.id = cc.customer_id
                  AND COALESCE(c.business_context, $1) = cc.business_context
                  AND c.archived_at IS NULL
                 WHERE cc.business_context = $1
                   AND ${customerChildReviewActiveSql('cc')}
                   AND ${customerChildReviewCandidateSql('cc')}`,
                [businessContext]
            );
            total = totalResult.rows[0].total;
        }

        res.json({
            success: true,
            businessContext,
            count: items.length,
            total,
            sourceRows: result.rows.length,
            items
        });
    } catch (err) {
        log.error('Customer children review list error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/children-review/:customerId/resolve', requireAction('customers.children.review'), async (req, res) => {
    const client = await pool.connect();
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const customerId = parseInt(req.params.customerId, 10);
        if (!Number.isInteger(customerId) || customerId <= 0) {
            return res.status(400).json({ error: 'Invalid customer ID' });
        }

        let children;
        try {
            if (!Array.isArray(req.body?.children)) {
                return res.status(400).json({ error: 'children must be an array' });
            }
            children = req.body.children
                .map((child, index) => normalizeChildInput(child, index, { requireName: true }))
                .filter(Boolean);
            await assertNoNewFutureBirthday(children);
        } catch (err) {
            if (err instanceof CustomerChildrenError) {
                return res.status(err.status || 400).json({ error: err.message, code: err.code, details: err.details });
            }
            throw err;
        }

        if (!children.length) {
            return res.status(400).json({ error: 'At least one child is required' });
        }

        const sourceChildIds = Array.isArray(req.body?.sourceChildIds)
            ? Array.from(new Set(req.body.sourceChildIds
                .map(value => Number(value))
                .filter(value => Number.isInteger(value) && value > 0)))
            : [];
        const reviewNote = cleanText(req.body?.reviewNote || req.body?.note);
        const reviewedAt = new Date().toISOString();
        const reviewedBy = req.user?.id || null;

        await client.query('BEGIN');

        const customerResult = await client.query(
            `SELECT *
             FROM customers
             WHERE id = $1
               AND COALESCE(business_context, $2) = $2
             FOR UPDATE`,
            [customerId, businessContext]
        );
        if (!customerResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Клієнта не знайдено' });
        }

        const sourceParams = [customerId, businessContext];
        let sourceFilter = `AND ${customerChildReviewActiveSql('cc')} AND ${customerChildReviewCandidateSql('cc')}`;
        if (sourceChildIds.length) {
            sourceParams.push(sourceChildIds);
            sourceFilter = `AND cc.id = ANY($3::bigint[]) AND ${customerChildReviewActiveSql('cc')} AND ${customerChildReviewCandidateSql('cc')}`;
        }
        const sourceResult = await client.query(
            `SELECT id, business_context, customer_id, lead_id, booking_id, name, birthday,
                    age_snapshot, note, source_kind, source_payload, sort_order,
                    dietary_tags, dietary_note, created_at, updated_at,
                    ${customerChildReviewIssueCodesSql('cc')} AS issue_codes
             FROM customer_children cc
             WHERE cc.customer_id = $1
               AND cc.business_context = $2
               ${sourceFilter}
             ORDER BY cc.sort_order ASC, cc.id ASC
             FOR UPDATE`,
            sourceParams
        );

        if (!sourceResult.rows.length) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Немає активних записів дітей для ручної ревізії' });
        }

        const resolvedSourceIds = sourceResult.rows.map(row => Number(row.id));
        // Only the rows shown in this review are replaced; children confirmed earlier stay.
        const sourceReviewPayload = {
            status: 'resolved',
            superseded: true,
            resolved_at: reviewedAt,
            resolved_by: reviewedBy,
            replacement_count: children.length,
            review_note: reviewNote,
            original_preserved: true
        };
        await client.query(
            `UPDATE customer_children
             SET source_payload = jsonb_set(
                     source_payload,
                     '{manual_review}',
                     COALESCE(source_payload->'manual_review', '{}'::jsonb) || $3::jsonb,
                     true
                 ),
                 updated_at = NOW()
             WHERE id = ANY($1::bigint[])
               AND business_context = $2`,
            [resolvedSourceIds, businessContext, JSON.stringify(sourceReviewPayload)]
        );

        for (const [index, child] of children.entries()) {
            await client.query(
                `INSERT INTO customer_children (
                    business_context, customer_id, lead_id, booking_id, name, birthday, age_snapshot, note,
                    source_kind, source_payload, sort_order, dietary_tags, dietary_note
                 )
                 VALUES ($1, $2, NULL, NULL, $3, $4, $5, $6, 'manual_review', $7::jsonb, $8, $9::text[], $10)`,
                [
                    businessContext,
                    customerId,
                    child.name,
                    child.birthday,
                    child.ageSnapshot,
                    child.note,
                    JSON.stringify({
                        source: 'customer_children_manual_review',
                        copy_rule: 'manual_review_resolution',
                        reviewed_at: reviewedAt,
                        reviewed_by: reviewedBy,
                        review_note: reviewNote,
                        source_child_ids: resolvedSourceIds,
                        input_index: index,
                        original_preserved_in_source_rows: true
                    }),
                    100 + index,
                    child.dietaryTags,
                    child.dietaryNote
                ]
            );
        }

        await syncBirthdayTagsAfterCustomerSave(client, customerId, reviewedBy);
        const savedChildren = await listCustomerChildren(customerId, businessContext, { client });
        const customer = applyCustomerChildrenProjection(mapCustomerRow(await withCustomerBookingMetrics(customerResult.rows[0], req, client)), savedChildren);
        await client.query('COMMIT');

        res.json({
            success: true,
            customer,
            resolvedSourceChildIds: resolvedSourceIds,
            children: customer.children || []
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err instanceof CustomerChildrenError) {
            return res.status(err.status || 400).json({ error: err.message, code: err.code, details: err.details });
        }
        log.error('Customer children review resolve error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        client.release();
    }
});

// Autocomplete search (for booking form dropdown)
router.get('/search', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const q = (req.query.q || '').trim();
        if (q.length < 2) return res.json([]);

        const searchQuery = buildCustomerSearchQuery({
            query: q,
            businessContext,
            user: req.user,
            includeSocialIdentities: await canSearchCustomerSocialIdentities()
        });
        if (!searchQuery) return res.json([]);

        const result = await pool.query(searchQuery.sql, searchQuery.params);
        const childrenMap = await loadCustomerChildrenMap(result.rows.map(row => row.id), businessContext);
        res.json(result.rows.map(row => applyCustomerChildrenProjection(
            mapCustomerRow(row),
            childrenMap.get(Number(row.id)) || []
        )));
    } catch (err) {
        log.error('Customer search error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v15.1: RFM analytics
router.get('/rfm', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const page = parseCustomerListPage(req.query);
        const params = [];
        const asOf = customerMetricsDate();
        const history = scopedBookingAggregateSql(req.user, params, 'b', businessContext, { asOf, rfmOnly: true });
        const contextSql = activeCustomerContextCondition(params, businessContext, 'c');
        const detail = scopedBookingAggregateSql(req.user, params, 'b', businessContext, { asOf, customerAlias: 'c' });
        // Score all active customers, including those with no history, but only
        // hydrate the requested IDs. A metadata row survives even an empty page.
        const result = await pool.query(`
            WITH cohort AS MATERIALIZED (
                SELECT c.id, h.recency_days, h.rfm_frequency, h.rfm_monetary
                FROM customers c
                LEFT JOIN (${history.sql}) h ON h.customer_id = c.id
                WHERE ${contextSql}
            ), selected AS (
                SELECT id, recency_days FROM cohort
                ORDER BY recency_days ASC NULLS LAST, id
                LIMIT $${params.push(page.limit)} OFFSET $${params.push(page.offset)}
            ), requested AS (
                SELECT id, recency_days, NULL::json AS cohort FROM selected
                UNION ALL
                SELECT NULL, NULL, COALESCE(json_agg(json_build_array(
                    id, recency_days, rfm_frequency, rfm_monetary::text
                )), '[]'::json) FROM cohort
            )
            SELECT r.cohort, c.id, c.name, c.phone, c.instagram, c.child_name, c.business_context,
                   ${customerMetricsProjectionSql()}, c.created_at, c.updated_at
            FROM requested r
            LEFT JOIN customers c ON c.id = r.id
            LEFT JOIN LATERAL (${detail.sql}) b_agg ON TRUE
            ORDER BY r.id IS NOT NULL, r.recency_days ASC NULLS LAST, r.id
        `, params);
        const [summary, ...rows] = result.rows;
        const withScores = calculateRFMScores(summary.cohort.map(([id, recencyDays, frequency, monetary]) => ({
            id, recencyDays, frequency: Number(frequency || 0), monetary: Number(monetary || 0)
        })));
        const byId = new Map(withScores.map(customer => [customer.id, customer]));
        const segments = { champions: 0, loyal: 0, potential: 0, atRisk: 0, lost: 0, noHistory: 0 };
        for (const c of withScores) {
            if (c.rfmSegment === 'champion') segments.champions++;
            else if (c.rfmSegment === 'loyal') segments.loyal++;
            else if (c.rfmSegment === 'potential') segments.potential++;
            else if (c.rfmSegment === 'at_risk') segments.atRisk++;
            else if (c.rfmSegment === 'no_history') segments.noHistory++;
            else segments.lost++;
        }

        // C-20: scores and segment counts use the whole business; the list is paged.
        const payload = {
            customers: rows.map(row => ({
                ...mapCustomerRow(row), ...byId.get(row.id), rfmLastBookingDate: row.rfm_last_visit || null
            })),
            total: withScores.length,
            limit: page.limit,
            offset: page.offset,
            hasMore: page.offset + page.limit < withScores.length
        };
        if (canUseAction(req.user, 'view_revenue')) {
            payload.segments = segments;
        }

        res.json(payload);
    } catch (err) {
        log.error('RFM analytics error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Repeat sales: "давно не були" and "постійні" with paging. Read-only, no money in the payload.
router.get('/repeat-sales', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const params = [];
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessContext, { repeatSalesOnly: true });
        const contextSql = activeCustomerContextCondition(params, businessContext, 'c');
        const queries = buildRepeatSalesQueries({
            segment: req.query.segment,
            sort: req.query.sort,
            page: req.query.page,
            bookingAggSql: bookingAgg.sql,
            contextSql,
            params
        });
        const result = await pool.query(queries.sql, queries.params);
        const counts = mapRepeatSalesCounts(result.rows[0]);
        const rows = result.rows.filter(row => row.id != null);
        const customers = rows.map(mapRepeatSalesRow);
        let omniSummaries = new Map();
        try {
            omniSummaries = await getCustomerOmniSummaries(rows, { pool });
        } catch (err) {
            log.warn('Repeat sales Omni summaries unavailable', { error: err.message });
        }
        const total = counts[queries.segment];
        res.json({
            segment: queries.segment,
            counts,
            total,
            page: queries.page,
            pages: Math.max(1, Math.ceil(total / queries.pageSize)),
            customers: customers.map(customer => ({
                ...customer,
                omniNavigation: omniSummaries.get(customer.id) || { action: 'unavailable', conversations: [], links: {} }
            }))
        });
    } catch (err) {
        log.error('Repeat sales error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v32.1: Customer segments (simplified from RFM)
router.get('/segments', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const asOf = customerMetricsDate();
        const now = new Date(asOf + 'T00:00:00Z');
        const threeMonthsAgo = new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const oneMonthAgo = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        const params = [threeMonthsAgo, oneMonthAgo];
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessContext, { asOf });
        const contextSql = activeCustomerContextCondition(params, businessContext, 'c');

        const result = await pool.query(`
            SELECT
                COUNT(*) FILTER (WHERE b.last_visit >= $1) AS active,
                COUNT(*) FILTER (WHERE b.last_visit < $1) AS sleeping,
                COUNT(*) FILTER (WHERE b.last_visit IS NULL) AS no_history,
                COUNT(*) FILTER (WHERE c.created_at >= $2::timestamp) AS new,
                COUNT(*) FILTER (WHERE COALESCE(b.spent, 0) >= 10000) AS vip
            FROM customers c
            LEFT JOIN (
                SELECT customer_id, rfm_last_visit AS last_visit, rfm_monetary AS spent
                FROM (${bookingAgg.sql}) scoped_bookings
            ) b ON b.customer_id = c.id
            WHERE ${contextSql}
        `, params);

        const row = result.rows[0];
        const canViewRevenue = canUseAction(req.user, 'view_revenue');
        res.json({
            success: true,
            segments: {
                active: parseInt(row.active) || 0,
                sleeping: parseInt(row.sleeping) || 0,
                noHistory: parseInt(row.no_history) || 0,
                new: parseInt(row.new) || 0,
                ...(canViewRevenue ? { vip: parseInt(row.vip) || 0 } : {})
            }
        });
    } catch (err) {
        log.error('Customer segments error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// v32.1: Upcoming birthdays (next N days)
router.get('/birthdays', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const days = Math.min(90, Math.max(1, parseInt(req.query.days) || 30));
        const rows = await queryUpcomingBirthdayRows(businessContext, days);

        const page = parseCustomerListPage(req.query);
        const upcoming = rows
            .filter(r => parseInt(r.days_until_birthday) >= 0 && parseInt(r.days_until_birthday) <= days);
        const filtered = upcoming
            .slice(page.offset, page.offset + page.limit)
            .map(r => ({
                id: r.id,
                parentName: r.parent_name,
                phone: r.phone,
                childName: r.child_name,
                childBirthday: r.child_birthday,
                daysUntilBirthday: parseInt(r.days_until_birthday)
            }));

        res.json({
            success: true,
            birthdays: filtered,
            total: upcoming.length,
            limit: page.limit,
            offset: page.offset,
            hasMore: page.offset + filtered.length < upcoming.length
        });
    } catch (err) {
        log.error('Birthdays error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// v15.1: CSV export — v19.14: rate limited
router.get('/export', requireAction('export_data'), requireAction('view_revenue'), exportLimiter, async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        let customerRows;
        const params = [];
        const contextSql = activeCustomerContextCondition(params, businessContext, 'c');
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessContext);
        const result = await pool.query(`SELECT c.*, ${customerMetricsProjectionSql()}
            FROM customers c LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id
            WHERE ${contextSql} ORDER BY c.name LIMIT 5000`, params);
        customerRows = result.rows;
        const childrenMap = await loadCustomerChildrenMap(customerRows.map(row => row.id), businessContext);
        const projectedCustomers = customerRows.map(row => applyCustomerChildrenProjection(
            mapCustomerRow(row),
            childrenMap.get(Number(row.id)) || []
        ));

        // Get cert counts from PostgreSQL
        const certResult = await pool.query(
            `SELECT customer_id, COUNT(*) AS cnt FROM certificates WHERE ${BUSINESS_CERTIFICATE_FILTER} GROUP BY customer_id`
        );
        const certMap = {};
        for (const r of certResult.rows) certMap[r.customer_id] = parseInt(r.cnt);

        const BOM = '\uFEFF';
        const header = [
            'ID', "Ім'я", 'Телефон', 'Instagram', 'Соц. ідентичності', 'Діти',
            'ДН дітей', 'Джерело', 'Нотатки', 'Бронювань',
            'Вартість бронювань (грн)', 'Перше минуле бронювання', 'Останнє минуле бронювання',
            'Сертифікатів', 'Створено'
        ].join(';');

        const rows = customerRows.map((r, index) => {
            const projected = projectedCustomers[index] || {};
            return [
                r.id,
                escapeCsv(r.name),
                escapeCsv(r.phone || ''),
                escapeCsv(r.instagram || ''),
                escapeCsv(formatSocialIdentities(r.social_identities, { instagram: r.instagram })),
                escapeCsv(projected.childNameDisplay || ''),
                escapeCsv(projected.childBirthdayDisplay || ''),
                escapeCsv(getCustomerSourceLabel(r.source)),
                escapeCsv(r.notes || ''),
                projected.totalBookings,
                projected.totalSpent,
                projected.firstVisit ? formatDate(projected.firstVisit) : '',
                projected.lastVisit ? formatDate(projected.lastVisit) : '',
                certMap[r.id] || 0,
                r.created_at ? formatDate(r.created_at) : ''
            ].join(';');
        });

        const csv = BOM + header + '\n' + rows.join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="customers_${new Date().toISOString().slice(0, 10)}.csv"`);
        res.send(csv);
    } catch (err) {
        log.error('Customer export error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v17.0: Excel export — v19.14: rate limited
router.get('/export-xlsx', requireAction('export_data'), requireAction('view_revenue'), exportLimiter, async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        let customerRows;
        const params = [];
        const contextSql = activeCustomerContextCondition(params, businessContext, 'c');
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessContext);
        const result = await pool.query(`SELECT c.*, ${customerMetricsProjectionSql()}
            FROM customers c LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id
            WHERE ${contextSql} ORDER BY c.name LIMIT 5000`, params);
        customerRows = result.rows;
        const childrenMap = await loadCustomerChildrenMap(customerRows.map(row => row.id), businessContext);
        const projectedCustomers = customerRows.map(row => applyCustomerChildrenProjection(
            mapCustomerRow(row),
            childrenMap.get(Number(row.id)) || []
        ));

        const certResult = await pool.query(
            `SELECT customer_id, COUNT(*) AS cnt FROM certificates WHERE ${BUSINESS_CERTIFICATE_FILTER} GROUP BY customer_id`
        );
        const certMap = {};
        for (const r of certResult.rows) certMap[r.customer_id] = parseInt(r.cnt);

        const ExcelJS = require('exceljs');
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Event Genix';
        const sheet = workbook.addWorksheet('Клієнти');

        sheet.columns = [
            { header: 'ID', key: 'id', width: 8 },
            { header: "Ім'я", key: 'name', width: 22 },
            { header: 'Телефон', key: 'phone', width: 16 },
            { header: 'Instagram', key: 'instagram', width: 18 },
            { header: 'Соц. ідентичності', key: 'socialIdentities', width: 28 },
            { header: 'Діти', key: 'childName', width: 28 },
            { header: 'ДН дітей', key: 'childBday', width: 24 },
            { header: 'Джерело', key: 'source', width: 14 },
            { header: 'Бронювань', key: 'bookings', width: 12 },
            { header: 'Вартість бронювань (₴)', key: 'spent', width: 24 },
            { header: 'Перше минуле бронювання', key: 'firstVisit', width: 24 },
            { header: 'Останнє минуле бронювання', key: 'lastVisit', width: 24 },
            { header: 'Сертифікатів', key: 'certs', width: 12 },
            { header: 'Нотатки', key: 'notes', width: 24 }
        ];

        // C-17: phones stay text in Excel (no scientific notation, no lost «+»).
        sheet.getColumn('phone').numFmt = '@';
        sheet.getRow(1).font = { bold: true };
        sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8E8E8' } };

        for (const [index, r] of customerRows.entries()) {
            const projected = projectedCustomers[index] || {};
            sheet.addRow({
                id: r.id,
                name: r.name || '',
                phone: r.phone || '',
                instagram: r.instagram || '',
                socialIdentities: formatSocialIdentities(r.social_identities, { instagram: r.instagram }),
                childName: projected.childNameDisplay || '',
                childBday: projected.childBirthdayDisplay || '',
                source: getCustomerSourceLabel(r.source),
                bookings: projected.totalBookings,
                spent: projected.totalSpent,
                firstVisit: projected.firstVisit || '',
                lastVisit: projected.lastVisit || '',
                certs: certMap[r.id] || 0,
                notes: r.notes || ''
            });
        }

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="customers_${new Date().toISOString().slice(0, 10)}.xlsx"`);
        await workbook.xlsx.write(res);
        res.end();
    } catch (err) {
        log.error('Customer export-xlsx error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v15.1: Stats overview
router.get('/stats', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;

        // PostgreSQL: JOIN bookings for real stats
        const canViewRevenue = canUseAction(req.user, 'view_revenue');
        const totalParams = [];
        const totalContextSql = activeCustomerContextCondition(totalParams, businessContext);
        const totalResult = await pool.query(`SELECT COUNT(*) FROM customers WHERE ${totalContextSql}`, totalParams);
        const sourceExpr = customerSourceSqlExpression('source');
        const sourceResult = await pool.query(
            `SELECT ${sourceExpr} AS source, COUNT(*) AS count
             FROM customers WHERE ${totalContextSql} GROUP BY ${sourceExpr} ORDER BY count DESC`,
            totalParams
        );
        const metricsParams = [];
        const bookingAgg = scopedBookingAggregateSql(req.user, metricsParams, 'b', businessContext);
        const metricsContextSql = activeCustomerContextCondition(metricsParams, businessContext, 'c');
        // No customer names here: the page shows only the total (C-06).
        const avgSpendProjection = canViewRevenue
            ? ', ROUND(AVG(COALESCE(b_agg.booking_spent, 0)), 0) AS avg_spent'
            : '';
        const avgResult = await pool.query(
            `SELECT ROUND(AVG(COALESCE(b_agg.booking_count, 0)), 1) AS avg_bookings${avgSpendProjection}
             FROM customers c
             LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id
             WHERE ${metricsContextSql}`
            , metricsParams);

        res.json({
            total: parseInt(totalResult.rows[0].count),
            bySource: sourceResult.rows.map(r => ({ source: r.source, count: parseInt(r.count) })),
            averages: avgResult.rows[0] || {
                avg_bookings: 0,
                ...(canViewRevenue ? { avg_spent: 0 } : {})
            }
        });
    } catch (err) {
        log.error('Customer stats error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v30.4: TAGS
// ==========================================

// List all unique tags (for filter dropdown)
// X-09: shared contact source catalog for the active business (lead, customer, booking forms).
router.get('/source-catalog', (req, res) => {
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    res.set('Cache-Control', 'private, max-age=300');
    res.json({ success: true, businessContext, ...sourceCatalogForBusiness(businessContext) });
});

router.get('/tags', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const caps = await getCustomerTagColumnCapabilities(pool);
        const result = await pool.query(
            `SELECT tag, color, COUNT(*) AS count
             FROM customer_tags ct
             JOIN customers c ON c.id = ct.customer_id
             WHERE ct.customer_id IS NOT NULL
               AND c.archived_at IS NULL
               AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             GROUP BY tag, color ORDER BY count DESC`,
            [businessContext]
        );
        const birthdayCounts = await pool.query(
            `SELECT EXTRACT(MONTH FROM bd.birthday)::integer AS month,
                    COUNT(DISTINCT c.id)::integer AS families, COUNT(*)::integer AS children
             FROM customers c CROSS JOIN LATERAL (${birthdayChildrenSql('c')}) bd
             WHERE COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
               AND c.archived_at IS NULL
             GROUP BY GROUPING SETS ((EXTRACT(MONTH FROM bd.birthday)), ())`,
            [businessContext]
        );
        const liveBirthdayTags = BIRTHDAY_SYSTEM_TAG_KEYS.map(key => {
            const month = key === 'birthday' ? null : Number(key.slice(-2));
            const counts = birthdayCounts.rows.find(row => (row.month === null ? null : Number(row.month)) === month);
            return { ...birthdaySystemTag(key), count: Number(counts?.families || 0),
                birthdayChildrenCount: Number(counts?.children || 0), liveBirthday: true };
        });
        res.json({
            success: true,
            tags: [...result.rows.filter(row => !Object.values(BIRTHDAY_TAG_LABELS).includes(row.tag)), ...liveBirthdayTags],
            predefined: PREDEFINED_TAGS,
            capabilities: {
                source: caps.hasSource,
                systemKey: caps.hasSystemKey,
                updatedAt: caps.hasUpdatedAt,
                systemTags: caps.hasSource && caps.hasSystemKey && caps.hasUpdatedAt
            }
        });
    } catch (err) {
        log.error('GET /tags error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Add tag to customer
router.post('/:id/tags', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const customerId = parseInt(req.params.id);
        const { tag, color } = req.body;
        if (!tag || !tag.trim()) return res.status(400).json({ error: 'Тег обовʼязковий' });
        const customer = await pool.query(
            `SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2 LIMIT 1`,
            [customerId, businessContext]
        );
        if (!customer.rows.length) return res.status(404).json({ error: 'Клієнта не знайдено' });
        const tagColor = color || PREDEFINED_TAGS.find(p => p.tag === tag.trim())?.color || '#6B7280';
        const result = await pool.query(
            `INSERT INTO customer_tags (customer_id, tag, color, created_by)
             VALUES ($1, $2, $3, $4) ON CONFLICT (customer_id, tag) DO NOTHING RETURNING *`,
            [customerId, tag.trim(), tagColor, req.user?.id || null]
        );
        if (result.rows.length === 0) return res.json({ success: true, message: 'Тег вже існує' });
        res.json({ success: true, tag: result.rows[0] });
    } catch (err) {
        log.error('POST /:id/tags error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Remove tag from customer
router.delete('/:id/tags/:tagId', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        await pool.query(
            `DELETE FROM customer_tags ct
             USING customers c
             WHERE ct.id = $1
               AND ct.customer_id = $2
               AND c.id = ct.customer_id
               AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
            [parseInt(req.params.tagId), parseInt(req.params.id), businessContext]
        );
        res.json({ success: true });
    } catch (err) {
        log.error('DELETE /:id/tags error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v30.4: DUPLICATES + MERGE
// ==========================================

router.get('/duplicates', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        // C-15: normalized phone + Instagram, without pairs marked «Це не дубль».
        const page = await findCustomerDuplicates(pool, { businessContext, ...parseDuplicatesPage(req.query) });
        res.json({ success: true, ...page });
    } catch (err) {
        log.error('GET /duplicates error', { code: err.code || 'UNKNOWN' });
        res.status(500).json({ error: 'Internal server error' });
    }
});

async function handleDuplicateDismissal(req, res, action) {
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    try {
        const pair = await action(pool, { businessContext, body: req.body || {}, userId: req.user?.id || null });
        res.json({ success: true, ...pair });
    } catch (err) {
        if (err instanceof CustomerDuplicateError) {
            return res.status(err.status).json({ success: false, code: err.code, error: err.message });
        }
        log.error('Customer duplicate mark failed', { code: err.code || 'UNKNOWN' });
        res.status(500).json({ success: false, error: 'Не вдалося зберегти позначку. Спробуйте ще раз.' });
    }
}

// «Це не дубль» — hides the pair; DELETE brings it back. No customer data changes.
router.post('/duplicates/dismiss', requireAction('customers.manage'), (req, res) => handleDuplicateDismissal(req, res, dismissCustomerDuplicate));
router.delete('/duplicates/dismiss', requireAction('customers.manage'), (req, res) => handleDuplicateDismissal(req, res, restoreCustomerDuplicate));

router.get('/:primaryId/merge-preview', requireAction('customers.manage'), async (req, res) => {
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    res.set('Cache-Control', 'no-store');
    try {
        const preview = await previewCustomerMerge(pool, req.params.primaryId, req.query.duplicateId, businessContext);
        res.json({ success: true, preview });
    } catch (error) {
        if (error instanceof CustomerMergeError) {
            return res.status(error.status).json({ success: false, code: error.code, error: error.message });
        }
        log.error('Customer merge preview failed', { code: error.code || 'UNKNOWN' });
        res.status(500).json({ success: false, error: 'Не вдалося перевірити зв’язки. Це не означає, що конфліктів немає.' });
    }
});

// C-15: the merge itself (services/customerMerge.mergeCustomers) is built but
// stays off until the owner approves Red block CUSTOMER-MERGE.
router.post('/:primaryId/merge', requireAction('customers.manage'), async (req, res) => {
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    if (!isCustomerMergeApplyEnabled()) {
        return res.status(409).json({
            success: false,
            code: 'CUSTOMER_MERGE_DISABLED',
            error: 'Об’єднання клієнтів тимчасово недоступне до перевірки перенесення всіх зв’язків.'
        });
    }
    try {
        const body = req.body || {};
        const result = await mergeCustomers(pool, req.params.primaryId, body.duplicateId, businessContext, {
            userId: req.user?.id || null,
            expectedCounts: body.expectedCounts || null
        });
        res.json({ success: true, ...result });
    } catch (error) {
        if (error instanceof CustomerMergeError) {
            return res.status(error.status).json({ success: false, code: error.code, error: error.message, blockers: error.blockers || undefined });
        }
        log.error('Customer merge failed', { code: error.code || 'UNKNOWN' });
        res.status(500).json({ success: false, error: 'Не вдалося об’єднати картки. Дані не змінено.' });
    }
});

// ==========================================
// v30.4: CUSTOMER JOURNEY FUNNEL
// ==========================================

router.get('/journey-stats', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const params = [];
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessContext);
        const contextSql = activeCustomerContextCondition(params, businessContext, 'c');
        const result = await pool.query(`
            SELECT
                COUNT(*) FILTER (WHERE COALESCE(b_agg.booking_count, 0) = 0) AS prospects,
                COUNT(*) FILTER (WHERE b_agg.booking_count = 1) AS first_timers,
                COUNT(*) FILTER (WHERE b_agg.booking_count BETWEEN 2 AND 4) AS returning,
                COUNT(*) FILTER (WHERE b_agg.booking_count >= 5) AS loyal
            FROM customers c
            LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id
            WHERE ${contextSql}
        `, params);
        const leadsResult = await pool.query(
            "SELECT COUNT(*) AS cnt FROM leads WHERE status = 'new' AND COALESCE(business_context, 'event_genix') = $1",
            [businessContext]
        );
        const stats = result.rows[0];
        stats.leads = parseInt(leadsResult.rows[0].cnt);
        res.json({ success: true, stats });
    } catch (err) {
        log.error('GET /journey-stats error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v30.4: LTV
// ==========================================

router.get('/ltv', requireAction('view_revenue'), async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        res.status(410).json({ success: false, code: 'LTV_UNAVAILABLE', error: 'Прогноз LTV недоступний: його достовірність не підтверджена.' });
    } catch (err) {
        log.error('GET /ltv error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v30.4: NPS STATS
// ==========================================

router.get('/nps-stats', async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const summaryParams = [];
        const distParams = [];
        const recentParams = [];
        const sentParams = [];
        const legacySummaryParams = [];
        const legacyDistParams = [];
        const legacyRecentParams = [];
        const summaryScopeSql = customerScopeCondition(summaryParams, businessScope, 'er');
        const distScopeSql = customerScopeCondition(distParams, businessScope, 'er');
        const recentScopeSql = customerScopeCondition(recentParams, businessScope, 'er');
        const sentScopeSql = customerScopeCondition(sentParams, businessScope, 'b');
        const legacySummaryScopeSql = customerScopeCondition(legacySummaryParams, businessScope, 'er');
        const legacyDistScopeSql = customerScopeCondition(legacyDistParams, businessScope, 'er');
        const legacyRecentScopeSql = customerScopeCondition(legacyRecentParams, businessScope, 'er');
        const [summaryResult, distResult, recentResult, sentResult, legacySummaryResult, legacyDistResult, legacyRecentResult] = await Promise.all([
            pool.query(
                `SELECT COUNT(*)::int AS total_responses,
                        COUNT(*) FILTER (WHERE er.nps_score >= 9)::int AS promoters,
                        COUNT(*) FILTER (WHERE er.nps_score BETWEEN 7 AND 8)::int AS passives,
                        COUNT(*) FILTER (WHERE er.nps_score BETWEEN 0 AND 6)::int AS detractors
                 FROM event_reviews er
                 WHERE ${summaryScopeSql}
                   AND er.nps_score IS NOT NULL`,
                summaryParams
            ),
            pool.query(
                `SELECT er.nps_score::int AS score, COUNT(*)::int AS count
                 FROM event_reviews er
                 WHERE ${distScopeSql}
                   AND er.nps_score IS NOT NULL
                 GROUP BY er.nps_score
                 ORDER BY er.nps_score`,
                distParams
            ),
            pool.query(
                `SELECT er.id, er.booking_id, er.customer_id, er.customer_name, er.telegram_chat_id,
                        er.nps_score, er.comment, er.created_at, b.program_name, b.date
                 FROM event_reviews er
                 LEFT JOIN bookings b ON b.id = er.booking_id
                    AND COALESCE(b.business_context, 'event_genix') = COALESCE(er.business_context, 'event_genix')
                 WHERE ${recentScopeSql}
                   AND er.nps_score IS NOT NULL
                 ORDER BY er.created_at DESC
                 LIMIT 20`,
                recentParams
            ),
            pool.query(
                `SELECT COUNT(*)::int AS sent_count
                 FROM bookings b
                 WHERE ${sentScopeSql}
                   AND b.nps_sent_at IS NOT NULL`,
                sentParams
            ),
            pool.query(
                `SELECT COUNT(er.rating)::int AS total,
                        COALESCE(AVG(er.rating), 0)::numeric(3,1) AS avg_rating
                 FROM event_reviews er
                 WHERE ${legacySummaryScopeSql}
                   AND er.rating IS NOT NULL`,
                legacySummaryParams
            ),
            pool.query(
                `SELECT er.rating::int AS rating, COUNT(*)::int AS count
                 FROM event_reviews er
                 WHERE ${legacyDistScopeSql}
                   AND er.rating IS NOT NULL
                 GROUP BY er.rating
                 ORDER BY er.rating`,
                legacyDistParams
            ),
            pool.query(
                `SELECT er.id, er.booking_id, er.customer_id, er.customer_name, er.telegram_chat_id,
                        er.rating, er.comment, er.created_at, b.program_name, b.date
                 FROM event_reviews er
                 LEFT JOIN bookings b ON b.id = er.booking_id
                    AND COALESCE(b.business_context, 'event_genix') = COALESCE(er.business_context, 'event_genix')
                 WHERE ${legacyRecentScopeSql}
                   AND er.rating IS NOT NULL
                 ORDER BY er.created_at DESC
                 LIMIT 20`,
                legacyRecentParams
            )
        ]);

        const summary = summaryResult.rows[0] || {};
        const totalResponses = parseInt(summary.total_responses, 10) || 0;
        const promoters = parseInt(summary.promoters, 10) || 0;
        const passives = parseInt(summary.passives, 10) || 0;
        const detractors = parseInt(summary.detractors, 10) || 0;
        const percent = value => totalResponses > 0 ? Math.round((value / totalResponses) * 1000) / 10 : 0;
        const promoterPercent = percent(promoters);
        const passivePercent = percent(passives);
        const detractorPercent = percent(detractors);
        const npsScore = totalResponses > 0 ? Math.round(promoterPercent - detractorPercent) : 0;
        const sentCount = parseInt(sentResult.rows[0]?.sent_count, 10) || 0;
        const responseCount = totalResponses;
        const responseRate = sentCount > 0 ? Math.round((responseCount / sentCount) * 10000) / 10000 : 0;
        const distByScore = new Map(distResult.rows.map(row => [parseInt(row.score, 10), parseInt(row.count, 10) || 0]));
        const distribution = Array.from({ length: 11 }, (_, score) => ({
            score,
            count: distByScore.get(score) || 0
        }));
        const recentResponses = recentResult.rows.map(row => ({
            ...row,
            customerName: row.customer_name,
            npsScore: row.nps_score,
            createdAt: row.created_at,
            programName: row.program_name
        }));
        const legacySummary = legacySummaryResult.rows[0] || {};
        const legacyDistByRating = new Map(legacyDistResult.rows.map(row => [parseInt(row.rating, 10), parseInt(row.count, 10) || 0]));
        const legacyRecent = legacyRecentResult.rows.map(row => ({
            ...row,
            customerName: row.customer_name,
            createdAt: row.created_at,
            programName: row.program_name
        }));
        const legacyReviews = {
            total: parseInt(legacySummary.total, 10) || 0,
            avgRating: parseFloat(legacySummary.avg_rating) || 0,
            distribution: [1, 2, 3, 4, 5].map(rating => ({
                rating,
                count: legacyDistByRating.get(rating) || 0
            })),
            recent: legacyRecent
        };
        res.json({
            success: true,
            npsScore,
            totalResponses,
            promoters,
            passives,
            detractors,
            promoterPercent,
            passivePercent,
            detractorPercent,
            distribution,
            recentResponses,
            sentCount,
            responseCount,
            responseRate,
            legacyReviews,
            avgNps: npsScore,
            totalReviews: totalResponses,
            recent: recentResponses,
            recentReviews: recentResponses,
            businessScope: {
                mode: businessScope.mode,
                activeContext: businessScope.activeContext,
                selectedContexts: businessScope.selectedContexts
            }
        });
    } catch (err) {
        log.error('GET /nps-stats error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v30.4: COMMUNICATIONS
// ==========================================

router.get('/:id/communication-context', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const customerId = parseInt(req.params.id, 10);
        const exists = await pool.query(
            "SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 LIMIT 1",
            [customerId, businessContext]
        );
        if (!exists.rows.length) {
            return res.status(404).json({ success: false, error: 'Customer not found in this business context' });
        }
        const context = await getCustomerCommunicationContext(customerId, { businessContext });
        if (!context) {
            return res.status(404).json({ success: false, error: 'Клієнта не знайдено' });
        }
        res.json({ success: true, context });
    } catch (err) {
        log.error('GET /:id/communication-context error', err);
        res.status(500).json({ success: false, error: 'Помилка завантаження комунікаційного контексту' });
    }
});

router.get('/:id/communications', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const customerId = parseInt(req.params.id);
        const result = await pool.query(
            `SELECT cl.*, u.name AS created_by_name
             FROM communication_log cl
             JOIN customers c ON c.id = cl.customer_id AND COALESCE(c.business_context, 'event_genix') = $2
             LEFT JOIN users u ON cl.created_by = u.id
             WHERE cl.customer_id = $1
             ORDER BY cl.created_at DESC LIMIT 100`, [customerId, businessContext]
        );
        res.json({ success: true, communications: result.rows });
    } catch (err) {
        log.error('GET /:id/communications error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

const CUSTOMER_NOTE_MAX_LENGTH = 2000;

router.post('/:id/communications', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const customerId = parseInt(req.params.id);
        const { type, direction } = req.body || {};
        const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim() : '';
        if (!type) return res.status(400).json({ error: 'Тип обовʼязковий' });
        if (!summary) return res.status(400).json({ error: 'Напишіть текст нотатки', code: 'NOTE_EMPTY' });
        if (summary.length > CUSTOMER_NOTE_MAX_LENGTH) {
            return res.status(400).json({ error: `Нотатка задовга: до ${CUSTOMER_NOTE_MAX_LENGTH} символів`, code: 'NOTE_TOO_LONG' });
        }
        const exists = await pool.query(
            "SELECT id FROM customers WHERE id = $1 AND COALESCE(business_context, 'event_genix') = $2 LIMIT 1",
            [customerId, businessContext]
        );
        if (!exists.rows.length) return res.status(404).json({ error: 'Клієнта не знайдено' });
        const result = await pool.query(
            `INSERT INTO communication_log (customer_id, type, direction, summary, created_by)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [customerId, type, direction || 'internal', summary, req.user?.id || null]
        );
        res.json({ success: true, communication: result.rows[0] });
    } catch (err) {
        log.error('POST /:id/communications error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ==========================================
// v30.4: VCARD EXPORT
// ==========================================

router.get('/export-vcf', requireAction('export_data'), exportLimiter, async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await pool.query(
            "SELECT * FROM customers WHERE COALESCE(business_context, 'event_genix') = $1 AND archived_at IS NULL ORDER BY name LIMIT 5000",
            [businessContext]
        );
        const childrenMap = await loadCustomerChildrenMap(result.rows.map(row => row.id), businessContext);
        const vcards = result.rows.map(r => {
            const projected = applyCustomerChildrenProjection(
                mapCustomerRow(r),
                childrenMap.get(Number(r.id)) || []
            );
            const lines = [
                'BEGIN:VCARD',
                'VERSION:3.0',
                `FN:${(r.name || '').replace(/[;\n]/g, ' ')}`,
            ];
            if (r.phone) lines.push(`TEL;TYPE=CELL:${r.phone}`);
            if (r.instagram) lines.push(`X-INSTAGRAM:${r.instagram}`);
            if (projected.childNameDisplay) {
                const birthdayText = projected.childBirthdayDisplay ? `; ДН: ${projected.childBirthdayDisplay}` : '';
                lines.push(`NOTE:Діти: ${projected.childNameDisplay}${birthdayText}${r.notes ? ' | ' + r.notes.replace(/\n/g, ' ') : ''}`);
            }
            else if (r.notes) lines.push(`NOTE:${r.notes.replace(/\n/g, ' ')}`);
            if (projected.childBirthday) {
                const d = new Date(projected.childBirthday);
                lines.push(`BDAY:${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`);
            }
            lines.push('END:VCARD');
            return lines.join('\r\n');
        });
        res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="customers_${new Date().toISOString().slice(0,10)}.vcf"`);
        res.send(vcards.join('\r\n'));
    } catch (err) {
        log.error('GET /export-vcf error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// C-03: vCard import with a preview (services/customerVcfImport.js).
// The page sends the file as multipart field `vcf`; JSON `vcfData` is accepted
// for scripts. Preview never writes. The commit creates only confirmed new
// contacts and stays off (410) until the owner approves Red block VCF-IMPORT.
const vcfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: VCF_MAX_BYTES, files: 1 } });

function handleVcfUpload(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    vcfUpload.single('vcf')(req, res, (err) => {
        if (!err) return next();
        const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
        res.status(status).json({ success: false, code: 'vcf_upload_failed', error: status === 413 ? 'Файл завеликий (до 2 МБ).' : 'Не вдалося прочитати файл.' });
    });
}

function sendVcfImportError(res, err, label) {
    if (err instanceof VcfImportError) {
        return res.status(err.status).json({ success: false, code: err.code, error: err.message });
    }
    log.error(label, { code: err?.code || 'UNKNOWN' });
    return res.status(500).json({ success: false, error: 'Не вдалося обробити файл vCard.' });
}

router.post('/import-vcf/preview', requireAction('customers.manage'), handleVcfUpload, async (req, res) => {
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    res.set('Cache-Control', 'no-store');
    try {
        const preview = await previewVcfImport(pool, { text: vcfTextFromRequest(req), businessContext });
        res.json({ success: true, importEnabled: isVcfImportEnabled(), ...preview });
    } catch (err) {
        sendVcfImportError(res, err, 'POST /import-vcf/preview error');
    }
});

router.post('/import-vcf', (req, res, next) => {
    if (isVcfImportEnabled()) return next();
    res.status(410).json({
        success: false,
        code: 'customer_vcf_import_disabled',
        error: 'Імпорт vCard тимчасово вимкнено. Додайте клієнтів вручну.'
    });
}, requireAction('customers.manage'), handleVcfUpload, async (req, res) => {
    const businessContext = ensureBusinessContext(req, res);
    if (!businessContext) return;
    try {
        const body = req.body || {};
        const result = await commitVcfImport(pool, {
            text: vcfTextFromRequest(req),
            businessContext,
            selected: body.selected,
            fileHash: body.fileHash
        });
        res.json({ success: true, created: result.created, skipped: result.skipped, createdIds: result.createdIds });
    } catch (err) {
        sendVcfImportError(res, err, 'POST /import-vcf error');
    }
});

// ==========================================
// v30.4: BULK MESSAGING
// ==========================================

router.post('/bulk-message', requireAction('customers.manage'), async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const { filters, template, dryRun } = req.body || {};
        if (dryRun !== true) {
            return res.status(501).json({
                success: false,
                code: 'bulk_delivery_unavailable',
                error: 'Масова доставка недоступна. Підготуйте повідомлення та відкрийте діалог в Omni.'
            });
        }
        if (typeof template !== 'string' || !template.trim()) {
            return res.status(400).json({ success: false, error: 'Текст повідомлення обовʼязковий' });
        }

        const templateError = validateGreetingTemplate(template);
        if (templateError) return res.status(400).json({ success: false, error: templateError });

        // Build filter query
        const conditions = [];
        const params = [];
        conditions.push(activeCustomerContextCondition(params, businessContext, 'c'));
        const birthdayFilter = customerBirthdayTagFilterSql(filters?.tags || [], params);
        if (birthdayFilter.condition) conditions.push(birthdayFilter.condition);
        const minVisits = parseCustomerVisitBound(filters?.minVisits);
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessContext);
        if (minVisits !== null) {
            params.push(minVisits);
            conditions.push(`COALESCE(b_agg.booking_count, 0) >= $${params.length}`);
        }
        if (filters?.source) {
            params.push(normalizeCustomerSource(filters.source, { unknownAsNull: false }));
            conditions.push(`${customerSourceSqlExpression('c.source')} = $${params.length}`);
        }
        const where = 'WHERE ' + conditions.join(' AND ');

        // Count the whole segment but render one bounded, read-only page of the preview.
        const previewLimit = 50;
        const previewPage = Math.min(1000, Math.max(1, Number.parseInt(filters?.page, 10) || 1));
        const result = await pool.query(
            `SELECT c.id, c.name, c.phone, c.child_name, c.child_birthday, c.instagram, c.business_context,
                    COUNT(*) OVER() AS segment_count
                    ${birthdayFilter.selection ? ', SUM(birthday_segment.child_count) OVER() AS birthday_children_count' : ''}
             FROM customers c
             LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id
             ${birthdayFilter.join} ${where}
             ORDER BY c.name, c.id
             LIMIT ${previewLimit} OFFSET ${(previewPage - 1) * previewLimit}`, params
        );
        let omniSummaries = new Map();
        try {
            omniSummaries = await getCustomerOmniSummaries(result.rows, { pool });
        } catch (err) {
            log.warn('Greeting preview Omni summaries unavailable', { error: err.message });
        }

        const childrenMap = await loadCustomerChildrenMap(result.rows.map(row => row.id), businessContext);
        const customers = result.rows.map(row => applyCustomerChildrenProjection(
            mapCustomerRow(row),
            childrenMap.get(Number(row.id)) || []
        ));

        const previews = customers.map(customer => {
            const birthdayChildren = birthdayFilter.selection
                ? selectedBirthdayChildren(customer.children, birthdayFilter.selection, businessContext) : null;
            const neutral = birthdayChildren && (!birthdayChildren.length || birthdayChildren.some(child => !child.name));
            const values = {
                name: customer.name || '',
                childName: birthdayChildren
                    ? (neutral ? (!birthdayChildren.length ? 'вашу родину' : birthdayChildren.length > 1 ? 'ваших дітей' : 'вашу дитину') : customerChildrenNameDisplay(birthdayChildren))
                    : customer.childNameDisplay || customer.childName || '',
                childBirthday: birthdayChildren ? customerChildrenBirthdayDisplay(birthdayChildren) || ''
                    : customer.childBirthdayDisplay || customer.childBirthday || '',
                phone: customer.phone || ''
            };
            const message = template.replace(/\{(name|childName|childBirthday|phone)\}/g, (_, key) => values[key]);
            const omniLinks = omniSummaries.get(Number(customer.id))?.links || {};
            return { customerId: customer.id, name: customer.name || '', message,
                omniHref: omniLinks.omniExact || omniLinks.omniSearch || null,
                ...(birthdayChildren ? { birthdayChildren: birthdayChildren.map(child => ({
                    id: child.id, name: child.name, birthday: child.birthday
                })), timing: greetingTiming(birthdayChildren.map(child => child.birthday)), neutralGreeting: Boolean(neutral) } : {}) };
        });
        const segmentCount = Number(result.rows[0]?.segment_count || 0);
        res.json({
            success: true,
            dryRun: true,
            deliveryAvailable: false,
            segmentCount,
            ...(birthdayFilter.selection ? { birthdaySegment: {
                months: birthdayFilter.selection.months, familyCount: segmentCount,
                childCount: Number(result.rows[0]?.birthday_children_count || 0)
            } } : {}),
            recipientCount: segmentCount,
            previewLimit,
            page: previewPage,
            pages: Math.max(1, Math.ceil(segmentCount / previewLimit)),
            previews
        });
    } catch (err) {
        log.error('POST /bulk-message error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// List customers (with pagination, search, and filters)
// Latest lead per customer for list rows. lead_customer_links is the source of
// truth; customers.lead_id is only a fallback for records without a link row.
// Both the link and the lead must belong to the customer's own business.
const CUSTOMER_LATEST_LEAD_SQL = `
    SELECT DISTINCT ON (c.id)
           c.id AS customer_id,
           l.id AS lead_id,
           l.pipeline_stage,
           l.status
      FROM customers c
      JOIN LATERAL (
            SELECT lcl.lead_id, 0 AS link_rank, lcl.updated_at AS link_updated_at, lcl.id AS link_id
              FROM lead_customer_links lcl
             WHERE lcl.customer_id = c.id
               AND lcl.business_context = COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
            UNION ALL
            SELECT c.lead_id, 1, NULL::timestamp, 0
             WHERE c.lead_id IS NOT NULL
      ) candidate ON TRUE
      JOIN leads l
        ON l.id = candidate.lead_id
       AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
       AND l.archived_at IS NULL
     WHERE c.id = ANY($1::int[])
     ORDER BY c.id, candidate.link_rank, candidate.link_updated_at DESC NULLS LAST, candidate.link_id DESC`;

async function loadCustomerLatestLeads(customerIds, db = pool) {
    const ids = [...new Set((customerIds || []).map(Number).filter(id => Number.isInteger(id) && id > 0))];
    const latest = new Map();
    if (!ids.length) return latest;
    const result = await db.query(CUSTOMER_LATEST_LEAD_SQL, [ids]);
    for (const row of result.rows) {
        latest.set(Number(row.customer_id), {
            leadId: row.lead_id,
            leadPipelineStage: row.pipeline_stage || null,
            leadStatus: row.status || null
        });
    }
    return latest;
}

function applyCustomerLatestLead(customer, latestLead) {
    if (latestLead) {
        customer.leadId = latestLead.leadId;
        customer.leadPipelineStage = latestLead.leadPipelineStage;
        customer.leadStatus = latestLead.leadStatus;
    } else {
        // A stale customers.lead_id pointing at a missing or foreign lead is not a lead.
        customer.leadId = null;
        customer.leadPipelineStage = null;
        customer.leadStatus = null;
    }
    return customer;
}

router.get('/', async (req, res) => {
    try {
        const businessScope = ensureBusinessScope(req, res);
        if (!businessScope) return;
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
        const offset = (page - 1) * limit;
        const search = (req.query.search || '').trim().replace(/\s+/g, ' ');
        const source = (req.query.source || '').trim();
        const minVisits = parseCustomerVisitBound(req.query.minVisits);
        const maxVisits = parseCustomerVisitBound(req.query.maxVisits);
        const dateFrom = customerVisitDate(req.query.dateFrom);
        const dateTo = customerVisitDate(req.query.dateTo);
        if (dateFrom === null || dateTo === null) return res.status(400).json({
            error: 'Перевірте дати періоду.', code: 'invalid_date_range'
        });
        if (dateFrom && dateTo && dateFrom > dateTo) return res.status(400).json({
            error: 'Початок періоду має бути не пізніше кінця.', code: 'invalid_date_range'
        });
        const sortBy = (req.query.sortBy || 'updated_at').trim();
        const tag = (req.query.tag || '').trim();

        if (sortBy === 'ltv') return res.status(400).json({ error: 'Сортування за прогнозним LTV недоступне.', code: 'LTV_UNAVAILABLE' });

        if (sortBy === 'total_spent' && !canUseAction(req.user, 'view_revenue')) {
            return res.status(403).json({ error: 'Insufficient permissions' });
        }


        // PostgreSQL
        const conditions = [];
        const params = [];
        conditions.push(customerScopeCondition(params, businessScope, 'c'));
        // X-11: the default list hides archived customers; ?archived=only opens the archive.
        const archiveView = parseArchiveView(req.query);
        conditions.push(archiveViewSql(archiveView, 'c'));

        if (search) {
            conditions.push(customerTextSearchSql(search, params, 'c', {
                includeSocialIdentities: await canSearchCustomerSocialIdentities()
            }));
        }
        if (source) {
            const normalizedSource = normalizeCustomerSource(source, { unknownAsNull: false });
            params.push(normalizedSource);
            conditions.push(`${customerSourceSqlExpression('c.source')} = $${params.length}`);
        }
        const hasDateFrom = Boolean(dateFrom);
        const hasDateTo = Boolean(dateTo);
        if (hasDateFrom) { params.push(dateFrom); conditions.push(`b_agg.real_last_visit >= $${params.length}::date`); }
        if (hasDateTo) { params.push(dateTo); conditions.push(`b_agg.real_last_visit <= $${params.length}::date`); }
        const birthdayFilter = customerBirthdayTagFilterSql(tag ? [tag] : [], params);
        if (birthdayFilter.condition) conditions.push(birthdayFilter.condition);

        const bookingFilters = hasDateFrom || hasDateTo || minVisits !== null || maxVisits !== null;
        const visitCountExpr = 'COALESCE(b_agg.booking_count, 0)';
        const bookingSorts = {
            total_bookings: `${visitCountExpr} DESC`, total_spent: 'COALESCE(b_agg.booking_spent, 0) DESC',
            last_visit: 'b_agg.real_last_visit DESC NULLS LAST', next_booking: 'b_agg.next_booking_date ASC NULLS LAST'
        };
        const pageBeforeMetrics = !bookingFilters && !Object.hasOwn(bookingSorts, sortBy);
        const customerParams = [...params];
        const bookingAgg = scopedBookingAggregateSql(req.user, params, 'b', businessScope,
            pageBeforeMetrics ? { customerAlias: 'c' } : undefined);
        const bookingJoin = pageBeforeMetrics
            ? `LEFT JOIN LATERAL (${bookingAgg.sql}) b_agg ON TRUE`
            : `LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id`;
        if (minVisits !== null) { params.push(minVisits); conditions.push(`${visitCountExpr} >= $${params.length}`); }
        if (maxVisits !== null) { params.push(maxVisits); conditions.push(`${visitCountExpr} <= $${params.length}`); }

        const where = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
        const allowedSorts = {
            'updated_at': 'c.updated_at DESC', 'name': 'c.name ASC',
            'created_at': 'c.created_at DESC', ...bookingSorts
        };
        const orderBy = Object.hasOwn(allowedSorts, sortBy) ? allowedSorts[sortBy] : allowedSorts.updated_at;

        const countResult = await pool.query(
            `SELECT COUNT(*)
                    ${birthdayFilter.selection ? ', COALESCE(SUM(birthday_segment.child_count), 0) AS birthday_children_count' : ''}
             FROM customers c
             ${bookingFilters ? bookingJoin : ''}
             ${birthdayFilter.join}
             ${where}`,
            bookingFilters ? params : customerParams
        );
        const total = parseInt(countResult.rows[0].count);

        const dataParams = [...params, limit, offset];
        const pagination = `ORDER BY ${orderBy}, c.id ASC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
        // Customer-only ordering can pick the page before reading any bookings.
        const dataSource = pageBeforeMetrics
            ? `FROM (SELECT c.* FROM customers c ${birthdayFilter.join} ${where} ${pagination}) c
               ${bookingJoin} ORDER BY ${orderBy}, c.id ASC`
            : `FROM customers c ${bookingJoin} ${birthdayFilter.join} ${where} ${pagination}`;
        const result = await pool.query(
            `SELECT c.*, ${customerMetricsProjectionSql()} ${dataSource}`,
            dataParams
        );

        // v30.4: Attach tags to each customer
        const customerIds = result.rows.map(r => r.id);
        let tagsMap = {};
        if (customerIds.length > 0) {
            try {
                const tagCaps = await getCustomerTagColumnCapabilities(pool);
                const tagsResult = await pool.query(
                    `SELECT ${customerTagSelectFields(tagCaps)}
                     FROM customer_tags
                     WHERE customer_id = ANY($1)`,
                    [customerIds]
                );
                for (const t of tagsResult.rows) {
                    if (!tagsMap[t.customer_id]) tagsMap[t.customer_id] = [];
                    tagsMap[t.customer_id].push(mapCustomerTagRow(t));
                }
            } catch { /* tags table may not exist yet */ }
        }

        const childrenMap = await loadCustomerChildrenMap(result.rows.map(r => r.id));
        let latestLeads = null;
        try {
            latestLeads = await loadCustomerLatestLeads(customerIds);
        } catch (err) {
            log.warn('Customer latest leads unavailable', { error: err.message });
        }
        let omniSummaries = new Map();
        try {
            omniSummaries = await getCustomerOmniSummaries(result.rows, { pool });
        } catch (err) {
            log.warn('Customer Omni summaries unavailable', { error: err.message });
        }
        res.json({
            customers: result.rows.map(r => {
                const c = applyCustomerChildrenProjection(
                    mapCustomerRow(r),
                    childrenMap.get(Number(r.id)) || []
                );
                if (latestLeads) applyCustomerLatestLead(c, latestLeads.get(Number(r.id)));
                c.tags = currentCustomerBirthdayTags(tagsMap[r.id] || [], c.children);
                c.omniNavigation = omniSummaries.get(Number(r.id)) || { action: 'unavailable', conversations: [], links: {} };
                return c;
            }),
            total, page, archiveView,
            ...(birthdayFilter.selection ? { birthdaySegment: {
                months: birthdayFilter.selection.months, familyCount: total,
                childCount: Number(countResult.rows[0].birthday_children_count || 0)
            } } : {}),
            pages: Math.ceil(total / limit)
        });
    } catch (err) {
        log.error('Customer list error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});
function mapCompactBookingLeadContext(row = {}) {
    const leadId = Number.parseInt(row.id ?? row.lead_id, 10);
    if (!Number.isInteger(leadId) || leadId <= 0) return null;
    const parsedChildrenCount = Number.parseInt(row.children_count, 10);
    const childrenCount = Number.isInteger(parsedChildrenCount) && parsedChildrenCount > 0
        ? parsedChildrenCount
        : null;
    return {
        leadId,
        childrenCount,
        eventDate: row.event_date || null,
        source: row.source || null,
        // X-03: the booking drawer offers to link only an open lead without a booking.
        pipelineStage: row.pipeline_stage || null,
        bookingId: row.booking_id || null
    };
}

function resolveCustomerBookingLeadContext(rows = []) {
    const uniqueRows = [];
    const seenLeadIds = new Set();
    for (const row of Array.isArray(rows) ? rows : []) {
        const context = mapCompactBookingLeadContext(row);
        if (!context || seenLeadIds.has(context.leadId)) continue;
        seenLeadIds.add(context.leadId);
        uniqueRows.push(context);
    }
    return {
        leadContext: uniqueRows.length === 1 ? uniqueRows[0] : null,
        leadContextAmbiguous: uniqueRows.length > 1
    };
}


// Get customer by ID (with booking history + certificates)
router.get('/:id', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const numId = parseInt(id);

        let customer;
        const detailParams = [numId];
        const bookingAgg = scopedBookingAggregateSql(req.user, detailParams, 'b', businessContext, { customerIds: [numId] });
        const contextSql = customerContextCondition(detailParams, businessContext, 'c');
        const result = await pool.query(
            `SELECT c.*, ${customerMetricsProjectionSql()} FROM customers c
             LEFT JOIN (${bookingAgg.sql}) b_agg ON b_agg.customer_id = c.id
             WHERE c.id = $1 AND ${contextSql}`, detailParams);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Клієнта не знайдено' });
        customer = applyCustomerChildrenProjection(
            mapCustomerRow(result.rows[0]),
            await listCustomerChildren(numId, businessContext)
        );
        customer.leadContext = null;
        customer.leadContextAmbiguous = false;

        try {
            // X-11: the booking drawer never offers an archived lead.
            const bookingLeadContextResult = await pool.query(
                `WITH durable_lead_ids AS (
                    SELECT lcl.lead_id
                    FROM lead_customer_links lcl
                    WHERE lcl.customer_id = $1
                      AND COALESCE(lcl.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                    UNION
                    SELECT c.lead_id
                    FROM customers c
                    WHERE c.id = $1
                      AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                      AND c.lead_id IS NOT NULL
                 )
                 SELECT l.id,
                        COALESCE(NULLIF(lep.children_count, 0), NULLIF(l.children_count, 0)) AS children_count,
                        COALESCE(lep.preferred_date, l.event_date) AS event_date,
                        COALESCE(NULLIF(l.source, ''), NULLIF(l.source_channel, '')) AS source,
                        COALESCE(NULLIF(l.pipeline_stage, ''), 'new') AS pipeline_stage,
                        l.booking_id
                 FROM durable_lead_ids dli
                 JOIN leads l ON l.id = dli.lead_id
                 LEFT JOIN lead_event_preferences lep
                   ON lep.lead_id = l.id
                  AND COALESCE(lep.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                 WHERE COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                   AND l.archived_at IS NULL
                 ORDER BY l.updated_at DESC NULLS LAST, l.id DESC
                 LIMIT 2`,
                [numId, businessContext]
            );
            Object.assign(customer, resolveCustomerBookingLeadContext(bookingLeadContextResult.rows));
        } catch (err) {
            log.warn('Customer booking lead context lookup failed', { customerId: numId, error: err?.message });
        }


        try {
            // One list of the customer's leads: link rows first, then the legacy
            // customers.lead_id when it has no link row yet (X-05).
            const linkedLeadsResult = await pool.query(
                `WITH candidate AS (
                    (SELECT DISTINCT ON (lcl.lead_id)
                            lcl.lead_id, 0 AS link_rank, lcl.updated_at AS link_updated_at, lcl.id AS link_id,
                            lcl.link_type, lcl.source AS link_source, lcl.created_at AS linked_at
                       FROM lead_customer_links lcl
                      WHERE lcl.customer_id = $1
                        AND COALESCE(lcl.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                      ORDER BY lcl.lead_id, lcl.updated_at DESC NULLS LAST, lcl.id DESC)
                    UNION ALL
                    (SELECT c.lead_id, 1, NULL::timestamp, 0, NULL, NULL, NULL::timestamp
                       FROM customers c
                      WHERE c.id = $1
                        AND c.lead_id IS NOT NULL
                        AND NOT EXISTS (
                            SELECT 1 FROM lead_customer_links own
                             WHERE own.customer_id = c.id AND own.lead_id = c.lead_id
                               AND COALESCE(own.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                        ))
                 )
                 SELECT l.id, l.pipeline_stage, l.status, l.client_name, l.phone, l.created_at, l.updated_at,
                        COALESCE(lep.preferred_date, l.event_date)::text AS event_date,
                        candidate.link_type, candidate.link_source, candidate.linked_at
                 FROM candidate
                 JOIN leads l ON l.id = candidate.lead_id
                 LEFT JOIN LATERAL (
                     SELECT pref.preferred_date
                       FROM lead_event_preferences pref
                      WHERE pref.lead_id = l.id
                        AND COALESCE(pref.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                      ORDER BY pref.updated_at DESC NULLS LAST, pref.id DESC
                      LIMIT 1
                 ) lep ON TRUE
                 WHERE COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                   AND l.archived_at IS NULL
                 ORDER BY candidate.link_rank, candidate.link_updated_at DESC NULLS LAST, candidate.link_id DESC
                 LIMIT 20`,
                [numId, businessContext]
            );
            customer.leadLinks = linkedLeadsResult.rows.map(row => ({
                id: row.id,
                pipelineStage: row.pipeline_stage || null,
                status: row.status || null,
                clientName: row.client_name || null,
                phone: row.phone || null,
                eventDate: row.event_date || null,
                linkType: row.link_type || null,
                linkSource: row.link_source || null,
                linkedAt: row.linked_at || null,
                createdAt: row.created_at || null,
                updatedAt: row.updated_at || null
            }));
            const primaryLead = linkedLeadsResult.rows[0] || null;
            customer.leadId = primaryLead ? primaryLead.id : null;
            customer.leadPipelineStage = primaryLead?.pipeline_stage || null;
            customer.leadStatus = primaryLead?.status || null;
        } catch (err) {
            log.warn('Customer lead links lookup failed', { customerId: numId, error: err?.message });
            customer.leadLinks = [];
        }

        if (!customer.leadPipelineStage && customer.leadId) {
            try {
                const leadResult = await pool.query(
                    `SELECT id, pipeline_stage, status
                     FROM leads
                     WHERE id = $1
                       AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                     LIMIT 1`,
                    [customer.leadId, businessContext]
                );
                const lead = leadResult.rows[0] || null;
                customer.leadPipelineStage = lead?.pipeline_stage || null;
                customer.leadStatus = lead?.status || null;
            } catch {
                customer.leadPipelineStage = null;
                customer.leadStatus = null;
            }
        }

        // Bookings + certificates from PostgreSQL
        const bookingParams = [numId, businessContext];
        const bookingVisibility = getVisibleBookingScope(req.user, bookingParams, 'b');
        const bookings = await pool.query(
            `SELECT id, date::text AS date, time, program_name, program_code, label, category, price, status, room, duration,
                    banquet_guests, banquet_adults, banquet_tables, banquet_menu
             FROM bookings b
             WHERE b.customer_id = $1
               AND COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
               AND NULLIF(BTRIM(b.linked_to), '') IS NULL
               ${bookingVisibility.sql}
             ORDER BY b.date DESC LIMIT 50`,
            bookingParams
        );
        customer.bookings = bookings.rows.map(b => ({
            id: b.id, date: b.date, time: b.time, programName: b.program_name,
            programCode: b.program_code, label: b.label, category: b.category, price: b.price,
            status: b.status, room: b.room, duration: b.duration,
            banquetGuests: b.banquet_guests, banquetAdults: b.banquet_adults,
            banquetTables: b.banquet_tables, banquetMenu: b.banquet_menu
        }));

        try {
            const certs = await pool.query(
                `SELECT id, cert_code, display_value, type_text, status, valid_until, issued_at
                 FROM certificates WHERE customer_id = $1 AND ${BUSINESS_CERTIFICATE_FILTER} ORDER BY issued_at DESC`, [numId]
            );
            customer.certificates = certs.rows.map(c => ({
                id: c.id, certCode: c.cert_code, displayValue: c.display_value,
                typeText: c.type_text, status: c.status, validUntil: c.valid_until, issuedAt: c.issued_at
            }));
        } catch { customer.certificates = []; }

        // v30.4: Tags
        try {
            customer.tags = currentCustomerBirthdayTags(await getCustomerTagsPg(pool, numId), customer.children);
        } catch { customer.tags = []; }

        // v33.8.0 Integration 5: Reviews + average_rating
        try {
            const reviewParams = [numId, businessContext];
            const reviewVisibility = getVisibleBookingScope(req.user, reviewParams, 'b');
            const reviews = await pool.query(
                `SELECT er.rating, er.comment, er.created_at, b.date, b.program_name
                 FROM event_reviews er
                 LEFT JOIN bookings b ON b.id = er.booking_id
                 WHERE er.customer_id = $1
                   AND COALESCE(er.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                   AND (er.booking_id IS NULL OR COALESCE(b.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2)
                   AND (er.booking_id IS NULL OR ${reviewVisibility.condition})
                 ORDER BY er.created_at DESC LIMIT 10`,
                reviewParams
            );
            customer.reviews = reviews.rows.map(r => ({
                rating: r.rating, comment: r.comment, createdAt: r.created_at,
                date: r.date, programName: r.program_name
            }));
        } catch { customer.reviews = []; }

        res.json(customer);
    } catch (err) {
        log.error('Customer get error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Create customer
router.post('/', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const input = normalizeCustomerPayload(req.body, { businessContext, isCreate: true });
        if (input.error) return res.status(400).json({ error: input.error, ...(input.code ? { code: input.code } : {}) });
        input.businessContext = businessContext;
        const { name } = input;
        if (!name) {
            return res.status(400).json({ error: "Ім'я клієнта обов'язкове" });
        }


        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await assertNoNewFutureBirthday(input.children);
            const result = await insertCustomerPg(input, client);
            const savedChildren = await saveCustomerChildrenFromCustomerApi(
                result.rows[0].id,
                input,
                businessContext,
                'customers.create',
                client
            );
            if (input.tagsProvided) {
                await syncManualCustomerTags(client, result.rows[0].id, input.tags, req.user?.id || null);
            }
            await syncBirthdayTagsAfterCustomerSave(client, result.rows[0].id, req.user?.id || null);
            const customer = applyCustomerChildrenProjection(mapCustomerRow(await withCustomerBookingMetrics(result.rows[0], req, client)), savedChildren);
            customer.tags = await getCustomerTagsPg(client, customer.id);
            await client.query('COMMIT');
            res.json(customer);
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    } catch (err) {
        if (isCustomerDuplicateError(err)) return sendCustomerDuplicateResponse(res);
        if (err instanceof CustomerChildrenError) {
            return res.status(err.status || 400).json({ error: err.message, code: err.code, details: err.details });
        }
        log.error('Customer create error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Update customer
router.put('/:id', async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const { id } = req.params;
        const input = normalizeCustomerPayload(req.body, { businessContext });
        if (input.error) return res.status(400).json({ error: input.error, ...(input.code ? { code: input.code } : {}) });
        input.businessContext = businessContext;
        const { name } = input;
        if (!name) {
            return res.status(400).json({ error: "Ім'я клієнта обов'язкове" });
        }

        // The schema guard uses the pool and must run before we lock a customer.
        await ensureCustomerSocialIdentitiesColumn();
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const current = await client.query(
                `SELECT phone FROM customers
                 WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                   AND archived_at IS NULL FOR UPDATE`,
                [parseInt(id, 10), businessContext]
            );
            if (!current.rows.length) {
                await client.query('ROLLBACK');
                if (await isCustomerArchived(id, businessContext, client)) {
                    return res.status(409).json({ error: CUSTOMER_ARCHIVED_ERROR, code: 'customer_archived' });
                }
                return res.status(404).json({ error: 'Клієнта не знайдено' });
            }
            const contacts = normalizeCustomerContacts(req.body, current.rows[0].phone);
            if (contacts.error) {
                await client.query('ROLLBACK');
                return res.status(400).json(contacts);
            }
            input.phone = contacts.phone;
            await assertNoNewFutureBirthday(input.children, { customerId: id, businessContext, client });
            const result = await updateCustomerPg(id, input, client);
            const savedChildren = await saveCustomerChildrenFromCustomerApi(
                result.rows[0].id,
                input,
                businessContext,
                'customers.update',
                client
            );
            if (input.tagsProvided) {
                await syncManualCustomerTags(client, result.rows[0].id, input.tags, req.user?.id || null);
            }
            await syncBirthdayTagsAfterCustomerSave(client, result.rows[0].id, req.user?.id || null);
            const customer = applyCustomerChildrenProjection(mapCustomerRow(await withCustomerBookingMetrics(result.rows[0], req, client)), savedChildren);
            customer.tags = await getCustomerTagsPg(client, customer.id);
            await client.query('COMMIT');
            res.json(customer);
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    } catch (err) {
        if (isCustomerDuplicateError(err)) return sendCustomerDuplicateResponse(res);
        if (err instanceof CustomerChildrenError) {
            return res.status(err.status || 400).json({ error: err.message, code: err.code, details: err.details });
        }
        log.error('Customer update error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// X-11 (DELETE-ARCHIVE): "delete" archives the customer. Bookings, certificates,
// children, lead links, tags and the CRM journal stay linked; restore brings it back.
router.delete('/:id', requireAction('customers.manage'), async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await archiveRecord(pool, 'customers', {
            id: req.params.id,
            businessContext,
            userId: req.user?.id || null
        });
        if (result.status === 'not_found') return res.status(404).json({ error: 'Клієнта не знайдено' });
        res.json(archiveResponse(result));
    } catch (err) {
        log.error('Customer archive error', err);
        res.status(500).json({ error: 'Не вдалося перенести клієнта в архів' });
    }
});

router.post('/:id/restore', requireAction('customers.manage'), async (req, res) => {
    try {
        const businessContext = ensureBusinessContext(req, res);
        if (!businessContext) return;
        const result = await restoreRecord(pool, 'customers', {
            id: req.params.id,
            businessContext,
            userId: req.user?.id || null
        });
        if (result.status === 'not_found') return res.status(404).json({ error: 'Клієнта не знайдено' });
        res.json(archiveResponse(result));
    } catch (err) {
        log.error('Customer restore error', err);
        res.status(500).json({ error: 'Не вдалося відновити клієнта' });
    }
});


// Row mapper (snake_case → camelCase)
function mapCustomerRow(row) {
    return {
        id: row.id,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        name: row.name,
        archivedAt: row.archived_at || null,
        phone: row.phone || null,
        instagram: row.instagram || null,
        leadId: row.lead_id || null,
        leadPipelineStage: row.lead_pipeline_stage || null,
        leadStatus: row.lead_status || null,
        childName: row.child_name || null,
        childBirthday: row.child_birthday || null,
        socialIdentities: normalizeSocialIdentities(row.social_identities, { instagram: row.instagram }),
        source: normalizeCustomerSource(row.source, { unknownAsNull: false }),
        sourceLabel: getCustomerSourceLabel(row.source),
        notes: row.notes || null,
        ...mapCustomerBookingMetrics(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function escapeCsv(str) {
    // C-17: formula guard and quoting live in one tested helper.
    return escapeCsvCell(str);
}

function formatDate(d) {
    if (!d) return '';
    if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) {
        const [year, month, day] = d.split('-');
        return `${day}.${month}.${year}`;
    }
    const date = new Date(d);
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yy = date.getFullYear();
    return `${dd}.${mm}.${yy}`;
}

module.exports = router;
