/**
 * routes/graduation.js — Graduation Event Builder API (v30.0.0)
 * Конструктор випускного: послуги, пакети, кошики, КП
 */
const router = require('express').Router();
const { createHash } = require('node:crypto');
const { pool, generateBookingNumber } = require('../db');
const { buildCustomerSearchQuery } = require('../services/customerSearchQuery');
const { canUseAction, requireAction, requirePageCapability, pageCapabilityDecision } = require('../middleware/auth');
const {
    BANQUET_SERVICE_LINE_ID,
    validateBookingWithinWorkingHours,
    validateDate,
    validateTime,
    minutesToTime,
    getKyivDateStr,
    getKyivTimeStr,
    getAnimatorTimelineLines,
    lockBookingConflictResources,
    checkServerConflicts,
    checkRoomConflict,
    mapBookingRowWithVersion
} = require('../services/booking');
const { canonicalizeBookingRoomResource, timelineResourceAvailability } = require('../services/timelineResources');
const { insertHistory } = require('../services/historyLog');
const {
    IDEMPOTENCY_KEY_CONFLICT,
    claimHermesIdempotencyKey,
    storeHermesIdempotencyResponse,
    stableJsonStringify
} = require('../services/hermesIdempotency');
const { broadcastBookingEvent } = require('../services/websocket');
const { publishInTransaction } = require('../services/eventBus');
const { processBookingAutomation } = require('../services/bookingAutomation');
const { createLogger } = require('../utils/logger');
const {
    isFinancialFieldKey,
    redactRevenueFieldKeys
} = require('../services/revenueAccessPolicy');
const ExcelJS = require('exceljs');
const {
    DEFAULT_DIPLOMA_TEMPLATE,
    toCamelTemplate,
    normalizeChildInput,
    CHILD_LIMITS,
    childInputIssues,
    childNameKey,
    repeatedChildNames,
    normalizeDiplomaWordingMode,
    mapChildRow,
    printableLabel,
    keepsAutoWish,
    pickWish,
    ROSTER_MAX_ROWS,
    parseRosterImport,
    markRosterMatches,
    countText,
    rosterTable,
    ROSTER_EXPORT_COLUMNS,
    buildDiplomaDocument,
    buildDiplomaPdfBuffer,
    buildRosterPrintSheet,
    buildRosterCsv
} = require('../services/graduationDiplomas');
const {
    buildGraduationTimelineItemsForQuote,
    buildGraduationSegmentsForQuote,
    resolveFirstUserByRoles,
    syncGraduationOpsForQuote
} = require('../services/graduationOpsAutomation');
const {
    DEFAULT_BUSINESS_CONTEXT,
    businessContextCatalog,
    normalizeKnownBusinessContext,
    resolveBusinessScope,
    requireBusinessScope,
    requireWritableBusinessScope,
    pushBusinessContextCondition
} = require('../services/businessContext');
const { syncBookingFinanceInTransaction } = require('../services/bookingFinanceSync');
const { userBusinessModuleState, userBusinessRegistryEntry } = require('../services/businessModuleRegistry');
const { companyTexts } = require('../services/companyCard');
const { isSeparateCopy } = require('../services/separateCopy');

const log = createLogger('Graduation');
const requireGraduationRevenue = requireAction('view_revenue');
// AC-22: graduation work (quotes, child packs, diplomas) follows the /graduation page
// right, the same on the page and the API. An accountant page preset is read-only;
// money fields stay behind view_revenue.
const requireGraduationWork = requirePageCapability('/graduation', { readOnlyRoles: ['accountant'] });
const GRADUATION_MODULE_ID = 'graduation';
const GRADUATION_BUSINESS_CONTEXT_UNAVAILABLE = 'graduation_business_context_unavailable';
const GRADUATION_SINGLE_BUSINESS_REQUIRED = 'graduation_single_business_required';
const GRADUATION_BOOKING_CONTEXT_UNSUPPORTED = 'graduation_booking_context_unsupported';
const GRADUATION_BOOKING_CONVERSION_CONTEXTS = Object.freeze([DEFAULT_BUSINESS_CONTEXT]);
const GRADUATION_DEFAULT_PRESENTATION = Object.freeze({
    businessLabel: 'Парк Закревського',
    proposalTitle: 'Випускний у Парку Закревського',
    proposalFooter: 'Парк Закревського Періоду',
    catalogTitle: 'Випускні 2026 — Парк Закревського',
    coverSubtitle: 'Парк Закревського періоду',
    catalogFooterBrand: 'Event Genix · Парк Закревського',
    catalogFooterContact: 'Київ, вул. Закревського 61/2 · 0800 75 35 53',
    coverContactLines: [
        '📞 (050) 344-37-71',
        '📍 Київ, вул. Закревського 61/2',
        '💬 @park_zakrevskogo'
    ]
});
const GRADUATION_PRICING_DEFAULTS = Object.freeze({ coefficient: 6, markup: 1.15 });
const GRADUATION_QUOTE_FINANCIAL_MUTATION_KEYS = new Set([
    'kidsCount',
    'kids_count',
    'discountPercent',
    'discount_percent',
    'selectedServices',
    'selected_services',
    'packageId',
    'package_id',
    'totalPerChild',
    'total_per_child',
    'totalAll',
    'total_all',
    'totalCost',
    'total_cost',
    'totalProfit',
    'total_profit',
    'profitMargin',
    'profit_margin'
]);

function rawGraduationBusinessContextInput(req) {
    return req?.body?.businessContext
        || req?.body?.business_context
        || req?.query?.businessContext
        || req?.query?.business_context
        || req?.headers?.['x-business-context']
        || null;
}

function rejectGraduationBusinessContext(res, businessContext, code = GRADUATION_BUSINESS_CONTEXT_UNAVAILABLE) {
    res.status(403).json({
        success: false,
        error: 'Graduation constructor is not enabled for this business context',
        code,
        businessContext: businessContext || null
    });
}

function requireGraduationBusinessContext(req, res, options = {}) {
    const rawRequested = rawGraduationBusinessContextInput(req);
    if (rawRequested && !normalizeKnownBusinessContext(rawRequested)
        && !/^[a-z][a-z0-9_]{2,63}$/.test(String(rawRequested).trim().toLowerCase())) {
        rejectGraduationBusinessContext(res, String(rawRequested), GRADUATION_BUSINESS_CONTEXT_UNAVAILABLE);
        return null;
    }

    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return null;
    if (options.write && !requireWritableBusinessScope(req, res, scope)) return null;
    if (scope.mode !== 'single') {
        res.status(400).json({
            success: false,
            error: 'Graduation endpoints require one active business context',
            code: GRADUATION_SINGLE_BUSINESS_REQUIRED
        });
        return null;
    }

    const businessContext = scope.activeContext || DEFAULT_BUSINESS_CONTEXT;
    if (!userBusinessModuleState(req.user, businessContext, GRADUATION_MODULE_ID).available) {
        rejectGraduationBusinessContext(res, businessContext);
        return null;
    }

    return businessContext;
}

function graduationBusinessContext(req) {
    return req?.graduationBusinessContext || DEFAULT_BUSINESS_CONTEXT;
}

function graduationBusinessCatalogEntry(businessContext = DEFAULT_BUSINESS_CONTEXT, user = null) {
    const normalized = normalizeKnownBusinessContext(businessContext) || String(businessContext || '').trim().toLowerCase();
    const registered = userBusinessRegistryEntry(user, normalized);
    if (registered) return {
        key: normalized,
        label: registered.businessLabel || registered.label || normalized,
        shortLabel: registered.businessShortLabel || registered.shortLabel || registered.businessLabel || normalized,
        registered: true
    };
    return businessContextCatalog().find(item => item.key === normalized) || {
        key: normalized,
        label: normalized,
        shortLabel: normalized
    };
}

/** A buyer's separate copy prints its own company card. Empty fields are left out. */
function separateCopyPresentation() {
    const { name, address, phone, website } = companyTexts();
    const contacts = [phone && `📞 ${phone}`, address && `📍 ${address}`, website && `🌐 ${website}`].filter(Boolean);
    return {
        businessLabel: name,
        proposalTitle: `Випускний — ${name}`,
        proposalFooter: [name, address, phone].filter(Boolean).join(' · '),
        catalogTitle: `Випускні 2026 — ${name}`,
        coverSubtitle: name,
        catalogFooterBrand: name,
        catalogFooterContact: [address, phone].filter(Boolean).join(' · '),
        coverContactLines: contacts.length ? contacts : [name]
    };
}

function graduationBusinessPresentation(businessContext = DEFAULT_BUSINESS_CONTEXT, user = null) {
    const entry = graduationBusinessCatalogEntry(businessContext, user);
    if (entry.key === DEFAULT_BUSINESS_CONTEXT && isSeparateCopy()) return separateCopyPresentation();
    if (entry.key === DEFAULT_BUSINESS_CONTEXT && !entry.registered) return { ...GRADUATION_DEFAULT_PRESENTATION };
    const businessLabel = entry.label || entry.shortLabel || entry.key;
    return {
        businessLabel,
        proposalTitle: `Випускний — ${businessLabel}`,
        proposalFooter: businessLabel,
        catalogTitle: `Випускні 2026 — ${businessLabel}`,
        coverSubtitle: businessLabel,
        catalogFooterBrand: businessLabel,
        catalogFooterContact: '',
        coverContactLines: [businessLabel]
    };
}

function graduationBookingConversionStatus(businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const entry = graduationBusinessCatalogEntry(businessContext);
    if (GRADUATION_BOOKING_CONVERSION_CONTEXTS.includes(entry.key)) {
        return { supported: true, businessContext: entry.key };
    }
    return {
        supported: false,
        businessContext: entry.key,
        code: GRADUATION_BOOKING_CONTEXT_UNSUPPORTED,
        error: 'Забронювати випускний із кошика поки можна лише в парку: для цієї компанії ще не налаштовано кімнати.'
    };
}

function pushGraduationContextCondition(params, businessContext, alias = '') {
    return pushBusinessContextCondition(params, businessContext || DEFAULT_BUSINESS_CONTEXT, alias);
}

function isGraduationWriteRequest(req) {
    return !['GET', 'HEAD', 'OPTIONS'].includes(String(req?.method || 'GET').toUpperCase());
}

router.use((req, res, next) => {
    const businessContext = requireGraduationBusinessContext(req, res, { write: isGraduationWriteRequest(req) });
    if (!businessContext) return;
    req.graduationBusinessContext = businessContext;
    next();
});

function canViewGraduationRevenue(req) {
    return canUseAction(req.user, 'view_revenue');
}

function shapeGraduationRevenuePayload(payload, req) {
    return canViewGraduationRevenue(req)
        ? payload
        : redactRevenueFieldKeys(payload);
}

function payloadTouchesFinancialFields(value) {
    if (Array.isArray(value)) return value.some(payloadTouchesFinancialFields);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, nestedValue]) => (
        isFinancialFieldKey(key) || payloadTouchesFinancialFields(nestedValue)
    ));
}

function requireRevenueForFinancialMutation(req, res, next) {
    if (!payloadTouchesFinancialFields(req.body)) return next();
    return requireGraduationRevenue(req, res, next);
}

function requireQuoteRevenueForFinancialMutation(req, res, next) {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const touchesQuoteComposition = Object.keys(body).some(key => (
        GRADUATION_QUOTE_FINANCIAL_MUTATION_KEYS.has(key)
    ));
    if (!touchesQuoteComposition && !payloadTouchesFinancialFields(body)) return next();
    return requireGraduationRevenue(req, res, next);
}

async function loadGraduationPricingSettings(businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const params = [];
    const contextCondition = pushGraduationContextCondition(params, businessContext);
    const result = await pool.query(
        `SELECT key, value FROM graduation_settings
         WHERE key IN ('coefficient', 'markup') AND ${contextCondition}`,
        params
    );
    const settings = { ...GRADUATION_PRICING_DEFAULTS };
    for (const row of result.rows) settings[row.key] = Number(row.value);
    return settings;
}

function calculateCatalogPrice(row, pricingSettings = GRADUATION_PRICING_DEFAULTS) {
    const pricePark = Number(row.price_park) || 0;
    const pricePerChild = Number(row.price_per_child) || 0;
    if (row.price_type !== 'formula' || !pricePark) return pricePerChild;
    const coefficient = Number(pricingSettings.coefficient) || GRADUATION_PRICING_DEFAULTS.coefficient;
    const markup = Number(pricingSettings.markup) || GRADUATION_PRICING_DEFAULTS.markup;
    return Math.ceil((pricePark / coefficient * markup) / 10) * 10;
}

function getTaskEngine() { return require('../services/taskEngine'); }
function _escH(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }

async function syncGraduationOpsSafe(quoteId, actor, reason = 'route', businessContext = DEFAULT_BUSINESS_CONTEXT) {
    try {
        return await syncGraduationOpsForQuote(quoteId, { actor: actor || {}, reason, businessContext });
    } catch (err) {
        log.error(`Graduation ops sync failed for quote ${quoteId} (${reason}): ${err.message}`);
        return { success: false, reason: 'sync_failed', error: err.message };
    }
}

/** An answer that stops a change: everything written before it is rolled back and the manager reads the reason. */
class GraduationRefusal extends Error {
    constructor(status, code, error, extra = {}) {
        super(error);
        this.status = status;
        this.body = { success: false, code, error, ...extra };
        // Pages read `details`: the field to correct is there as well.
        if (extra.field) this.body.details = { ...extra.details, field: extra.field };
    }
}

function sendGraduationFailure(res, err, title) {
    if (err instanceof GraduationRefusal) return res.status(err.status).json(err.body);
    log.error(title, err);
    return res.status(500).json({ success: false, error: 'Не вдалося завершити дію, зміни не збережено. Спробуйте ще раз.' });
}

async function inGraduationTransaction(work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK').catch(rollbackError => log.error('Graduation rollback failed', rollbackError));
        throw err;
    } finally {
        client.release();
    }
}

function mapServiceRow(row) {
    return {
        id: row.id,
        sortOrder: row.sort_order,
        name: row.name,
        description: row.description,
        durationMin: row.duration_min,
        pricePark: row.price_park,
        pricePerChild: row.price_per_child,
        priceType: row.price_type,
        costHost: row.cost_host,
        costCostume: row.cost_costume,
        costBalloonsPerKid: row.cost_balloons_per_kid,
        costAquagrimPerKid: row.cost_aquagrim_per_kid,
        costPrintPerKid: row.cost_print_per_kid,
        costDesignPerKid: row.cost_design_per_kid,
        costDelivery: row.cost_delivery,
        costIce: row.cost_ice,
        costOther: row.cost_other,
        costBox: row.cost_box,
        costMarkers: row.cost_markers,
        costSolution: row.cost_solution,
        costCleaning: row.cost_cleaning,
        costDrinksPerKid: row.cost_drinks_per_kid,
        costType: row.cost_type,
        category: row.category,
        minKids: row.min_kids,
        maxKids: row.max_kids,
        entryRule: row.entry_rule,
        isActive: row.is_active,
        catalogDescription: row.catalog_description || null,
        timelineVisible: row.timeline_visible !== false,
        operationKind: row.operation_kind || null,
        automationFlags: row.automation_flags || {},
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT
    };
}

function mapPublicServiceRow(row, pricingSettings) {
    return {
        id: row.id,
        sortOrder: row.sort_order,
        name: row.name,
        description: row.description,
        durationMin: row.duration_min,
        pricePerChild: calculateCatalogPrice(row, pricingSettings),
        category: row.category,
        minKids: row.min_kids,
        maxKids: row.max_kids,
        entryRule: row.entry_rule,
        isActive: row.is_active,
        catalogDescription: row.catalog_description || null,
        timelineVisible: row.timeline_visible !== false,
        operationKind: row.operation_kind || null,
        automationFlags: row.automation_flags || {},
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT
    };
}

function mapServiceRowForAccess(row, req, pricingSettings) {
    return canViewGraduationRevenue(req) ? mapServiceRow(row) : mapPublicServiceRow(row, pricingSettings);
}

function mapChildPackRow(row, childrenCountOverride = null) {
    if (!row) return null;
    return {
        id: row.id,
        name: row.name,
        institutionLabel: printableLabel(row.institution_label) || null,
        schoolName: row.school_name,
        classLabel: row.class_label,
        groupLabel: row.group_label,
        diplomaContextText: printableLabel(row.diploma_context_text) || null,
        wordingMode: row.wording_mode || 'standard',
        note: row.note,
        graduationQuoteId: row.graduation_quote_id,
        bookingId: row.booking_id,
        isArchived: row.is_archived,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        childrenCount: childrenCountOverride ?? Number(row.children_count || 0),
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function childPackContextText(pack) {
    if (!pack) return '';
    const candidates = [
        pack.diplomaContextText,
        pack.diploma_context_text,
        pack.institutionLabel,
        pack.institution_label,
        [pack.schoolName || pack.school_name, pack.classLabel || pack.class_label, pack.groupLabel || pack.group_label].filter(Boolean).join(' '),
        pack.name
    ];
    return candidates.map(printableLabel).find(Boolean) || '';
}

function routeTimeToMinutes(value) {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = parseInt(match[1], 10);
    const m = parseInt(match[2], 10);
    if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
}

function durationBetweenTimes(startTime, endTime) {
    const start = routeTimeToMinutes(startTime);
    const end = routeTimeToMinutes(endTime);
    if (start === null || end === null) return 0;
    return end >= start ? end - start : (24 * 60 - start + end);
}

function graduationSegmentExtent(segments = []) {
    return (Array.isArray(segments) ? segments : []).reduce((max, segment) => {
        const start = Number(segment.startOffsetMin || 0) || 0;
        const duration = Number(segment.durationMin || 0) || 0;
        return Math.max(max, start + duration);
    }, 0);
}

function normalizeChildPackInput(body = {}, fallback = {}) {
    const src = body.childPack || body.pack || body;
    const schoolName = String(src.schoolName ?? src.school_name ?? '').trim();
    const classLabel = String(src.classLabel ?? src.class_label ?? '').trim();
    const groupLabel = String(src.groupLabel ?? src.group_label ?? '').trim();
    const labelFromParts = [schoolName, classLabel, groupLabel].filter(Boolean).join(' ').trim();
    const name = String(src.name ?? src.title ?? src.institutionLabel ?? src.institution_label ?? fallback.name ?? labelFromParts ?? '').trim();
    // The number of a quote names the list for the staff and is never offered for printing.
    const ownName = printableLabel(name);
    const institutionLabel = String(src.institutionLabel ?? src.institution_label ?? labelFromParts ?? ownName ?? '').trim();
    const diplomaContextText = String(src.diplomaContextText ?? src.diploma_context_text ?? institutionLabel ?? ownName ?? '').trim();
    return {
        name: name || diplomaContextText || fallback.name || 'Graduation list',
        institutionLabel: institutionLabel || diplomaContextText || ownName || null,
        schoolName: schoolName || null,
        classLabel: classLabel || null,
        groupLabel: groupLabel || null,
        diplomaContextText: diplomaContextText || institutionLabel || ownName || null,
        wordingMode: normalizeDiplomaWordingMode(src.wordingMode || src.wording_mode),
        note: String(src.note ?? '').trim() || null
    };
}

function packPayloadToDb(input) {
    return [
        input.name,
        input.institutionLabel,
        input.schoolName,
        input.classLabel,
        input.groupLabel,
        input.diplomaContextText,
        input.wordingMode,
        input.note
    ];
}

async function getQuoteRow(db, id, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const params = [id];
    const contextCondition = pushGraduationContextCondition(params, businessContext);
    const result = await db.query(`SELECT * FROM graduation_quotes WHERE id = $1 AND ${contextCondition}`, params);
    return result.rows[0] || null;
}

const isRowId = value => /^[1-9]\d{0,9}$/.test(String(value)) && Number(value) <= 2147483647;

/** One request changes a quote at a time: the next one waits here and then sees the saved result. */
async function lockQuoteRow(client, id, businessContext) {
    const result = isRowId(id) ? await client.query(
        `SELECT * FROM graduation_quotes
         WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
         FOR UPDATE`,
        [id, businessContext]
    ) : { rows: [] };
    if (result.rows[0]) return result.rows[0];
    throw new GraduationRefusal(404, 'graduation_quote_not_found', 'Кошик не знайдено. Оновіть список.');
}

/** Bookings of these quotes by booking id: the state of a quote is read from its booking, never guessed. */
async function loadQuoteBookings(db, quotes, businessContext) {
    const ids = quotes.map(quote => quote.booking_id).filter(Boolean);
    if (!ids.length) return new Map();
    const result = await db.query(
        `SELECT id, date, time, duration, room, room_resource_id, line_id, status FROM bookings
         WHERE id = ANY($1::text[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [ids, businessContext]
    );
    return new Map(result.rows.map(row => [row.id, row]));
}

function isActiveQuoteBooking(booking) {
    return Boolean(booking) && String(booking.status || 'confirmed').trim().toLowerCase() !== 'cancelled';
}

function mapQuoteBooking(quote, booking) {
    if (!quote.booking_id) return null;
    if (!booking) return { id: quote.booking_id, status: 'missing' };
    return {
        id: booking.id,
        status: String(booking.status || 'confirmed').trim().toLowerCase(),
        date: booking.date,
        time: booking.time,
        duration: booking.duration,
        room: booking.room || null
    };
}

function quoteAlreadyBooked(booking) {
    const date = String(booking.date || '').split('-').reverse().join('.');
    return new GraduationRefusal(409, 'graduation_quote_already_booked',
        `Цей кошик уже заброньовано: ${booking.id}, ${date} о ${booking.time}. Змінюйте умови в бронюванні або створіть копію кошика.`,
        { details: { bookingId: booking.id, date: booking.date, time: booking.time, room: booking.room || null } });
}

/** The change belongs to the state that the manager has on the screen, not to whatever is saved now. */
function assertVersion(row, updatedAt, code, message) {
    if (updatedAt === undefined || updatedAt === null || updatedAt === '') return;
    if (new Date(updatedAt).getTime() === new Date(row.updated_at).getTime()) return;
    throw new GraduationRefusal(409, code, message, { details: { updatedAt: row.updated_at } });
}

const assertQuoteVersion = (quote, updatedAt) => assertVersion(quote, updatedAt, 'graduation_quote_changed',
    'Кошик уже змінили в іншому вікні. Відкрийте його чинну версію або збережіть свою копію.');

async function getChildPackById(db, id, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    if (!isRowId(id)) return null;
    const params = [id];
    const contextCondition = pushGraduationContextCondition(params, businessContext, 'p');
    const result = await db.query(
        `SELECT p.*, COUNT(c.id)::int AS children_count
         FROM graduation_child_packs p
         LEFT JOIN graduation_children c ON c.child_pack_id = p.id
            AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
         WHERE p.id = $1 AND ${contextCondition}
         GROUP BY p.id`,
        params
    );
    return result.rows[0] || null;
}

async function createChildPack(db, input, { quoteId = null, bookingId = null, username = null, businessContext = DEFAULT_BUSINESS_CONTEXT } = {}) {
    const result = await db.query(
        `INSERT INTO graduation_child_packs
            (name, institution_label, school_name, class_label, group_label, diploma_context_text,
             wording_mode, note, graduation_quote_id, booking_id, created_by, business_context)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING *`,
        [...packPayloadToDb(input), quoteId, bookingId, username || null, businessContext]
    );
    return result.rows[0];
}

async function updateChildPack(db, id, input, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const result = await db.query(
        `UPDATE graduation_child_packs SET
            name = $1,
            institution_label = $2,
            school_name = $3,
            class_label = $4,
            group_label = $5,
            diploma_context_text = $6,
            wording_mode = $7,
            note = $8,
            updated_at = NOW()
         WHERE id = $9 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $10
         RETURNING *`,
        [...packPayloadToDb(input), id, businessContext]
    );
    return result.rows[0] || null;
}

async function linkPackToQuote(db, packId, quoteId, { bookingId = null, businessContext = DEFAULT_BUSINESS_CONTEXT } = {}) {
    const pack = await getChildPackById(db, packId, businessContext);
    if (!pack) return null;
    await db.query(
        `UPDATE graduation_quotes
         SET child_pack_id = $1, diploma_context_locked = true
         WHERE id = $2 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
        [packId, quoteId, businessContext]
    );
    // Only what is not linked yet: an untouched list and its children keep their version.
    await db.query(
        `UPDATE graduation_child_packs
         SET graduation_quote_id = COALESCE(graduation_quote_id, $1),
             booking_id = COALESCE($2, booking_id),
             updated_at = NOW()
         WHERE id = $3 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4
           AND (graduation_quote_id IS NULL OR booking_id IS DISTINCT FROM COALESCE($2, booking_id))`,
        [quoteId, bookingId, packId, businessContext]
    );
    await db.query(
        `UPDATE graduation_children
         SET child_pack_id = $1,
             booking_id = COALESCE($2, booking_id),
             source_mode = CASE WHEN child_pack_id IS NULL THEN 'pack_load' ELSE source_mode END,
             updated_at = NOW()
         WHERE graduation_quote_id = $3
           AND child_pack_id IS NULL
           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4`,
        [packId, bookingId, quoteId, businessContext]
    );
    await db.query(
        `UPDATE graduation_children
         SET graduation_quote_id = COALESCE(graduation_quote_id, $1),
             booking_id = COALESCE($2, booking_id),
             updated_at = NOW()
         WHERE child_pack_id = $3
           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4
           AND (graduation_quote_id IS NULL OR booking_id IS DISTINCT FROM COALESCE($2, booking_id))`,
        [quoteId, bookingId, packId, businessContext]
    );
    return getChildPackById(db, packId, businessContext);
}

async function ensureQuoteChildPack(db, quote, body = {}, username = null, businessContext = quote?.business_context || DEFAULT_BUSINESS_CONTEXT) {
    if (!quote) return null;
    const explicitPackId = body.childPackId || body.child_pack_id || quote.child_pack_id;
    if (explicitPackId) {
        const linked = await linkPackToQuote(db, explicitPackId, quote.id, { bookingId: quote.booking_id || null, businessContext });
        if (linked) return linked;
    }
    const input = normalizeChildPackInput(body, { name: quote.quote_number || `Graduation ${quote.id}` });
    const created = await createChildPack(db, input, {
        quoteId: quote.id,
        bookingId: quote.booking_id || null,
        username,
        businessContext
    });
    await db.query(
        `UPDATE graduation_quotes
         SET child_pack_id = $1, diploma_context_locked = true
         WHERE id = $2 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
        [created.id, quote.id, businessContext]
    );
    return getChildPackById(db, created.id, businessContext);
}

async function loadQuoteChildPack(db, quote, businessContext = quote?.business_context || DEFAULT_BUSINESS_CONTEXT) {
    if (!quote) return null;
    if (quote.child_pack_id) return getChildPackById(db, quote.child_pack_id, businessContext);
    const params = [quote.id];
    const contextCondition = pushGraduationContextCondition(params, businessContext, 'p');
    const existing = await db.query(
        `SELECT p.*, COUNT(c.id)::int AS children_count
         FROM graduation_child_packs p
         LEFT JOIN graduation_children c ON c.child_pack_id = p.id
            AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}')
         WHERE p.graduation_quote_id = $1 AND ${contextCondition}
         GROUP BY p.id
         ORDER BY p.updated_at DESC, p.id DESC
         LIMIT 1`,
        params
    );
    return existing.rows[0] || null;
}

/** A DATE column is parsed as local midnight; the calendar day itself is what matters. */
function graduationDateText(value) {
    if (!(value instanceof Date)) return value;
    return [value.getFullYear(), value.getMonth() + 1, value.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

function mapQuoteRow(row, childPack = null) {
    const pack = childPack ? mapChildPackRow(childPack) : null;
    return {
        id: row.id,
        quoteNumber: row.quote_number,
        customerId: row.customer_id,
        kidsCount: row.kids_count,
        discountPercent: row.discount_percent,
        selectedServices: row.selected_services,
        packageId: row.package_id,
        totalPerChild: row.total_per_child,
        totalAll: row.total_all,
        totalCost: row.total_cost,
        totalProfit: row.total_profit,
        profitMargin: row.profit_margin,
        status: row.status,
        bookingId: row.booking_id,
        eventDate: graduationDateText(row.event_date),
        eventStartTime: row.event_start_time,
        eventEndTime: row.event_end_time,
        eventTimeMode: row.event_time_mode,
        serviceTiming: row.service_timing || [],
        childPackId: row.child_pack_id,
        diplomaContextLocked: row.diploma_context_locked,
        businessContext: row.business_context || DEFAULT_BUSINESS_CONTEXT,
        childPack: pack,
        diplomaContextText: childPackContextText(pack || childPack),
        diplomaWordingMode: pack?.wordingMode || childPack?.wording_mode || 'standard',
        notes: row.notes,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function buildGraduationQuoteUpdate(body, id, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const input = body && typeof body === 'object' ? body : {};
    const assignments = [];
    const values = [];
    const addOptional = (column, key, transform = value => value) => {
        if (!Object.prototype.hasOwnProperty.call(input, key)) return;
        values.push(transform(input[key]));
        assignments.push(`${column} = $${values.length}`);
    };
    const nullable = value => value === '' ? null : value;

    addOptional('kids_count', 'kidsCount');
    addOptional('discount_percent', 'discountPercent');
    addOptional('selected_services', 'selectedServices', value => value === null ? null : JSON.stringify(value));
    addOptional('package_id', 'packageId', nullable);
    addOptional('total_per_child', 'totalPerChild');
    addOptional('total_all', 'totalAll');
    addOptional('total_cost', 'totalCost');
    addOptional('total_profit', 'totalProfit');
    addOptional('profit_margin', 'profitMargin');
    addOptional('notes', 'notes');
    addOptional('customer_id', 'customerId', nullable);
    addOptional('event_date', 'eventDate', nullable);
    addOptional('event_start_time', 'eventStartTime', nullable);
    addOptional('event_end_time', 'eventEndTime', nullable);
    addOptional('event_time_mode', 'eventTimeMode', nullable);
    addOptional('service_timing', 'serviceTiming', value => value === null ? null : JSON.stringify(value));

    assignments.push('updated_at = NOW()');
    values.push(id);
    values.push(businessContext || DEFAULT_BUSINESS_CONTEXT);
    return {
        query: `UPDATE graduation_quotes SET ${assignments.join(', ')} WHERE id = $${values.length - 1} AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $${values.length} RETURNING *`,
        values
    };
}

function graduationServiceIdsFromPayload(selectedServices) {
    return [...new Set((Array.isArray(selectedServices) ? selectedServices : [])
        .map(item => Number(item?.serviceId ?? item?.service_id ?? item?.id ?? item))
        .filter(Number.isInteger))];
}

async function requireGraduationPackageReference(packageId, businessContext, res) {
    if (!packageId) return true;
    const result = await pool.query(
        `SELECT id FROM graduation_packages
         WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [packageId, businessContext]
    );
    if (result.rows.length > 0) return true;
    res.status(400).json({
        success: false,
        error: 'Цього пакета немає в каталозі компанії. Виберіть інший пакет.',
        code: 'graduation_package_context_mismatch'
    });
    return false;
}

async function requireGraduationServiceReferences(selectedServices, businessContext, res) {
    const serviceIds = graduationServiceIdsFromPayload(selectedServices);
    if (!serviceIds.length) return true;
    const result = await pool.query(
        `SELECT id FROM graduation_services
         WHERE id = ANY($1::int[])
           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [serviceIds, businessContext]
    );
    const found = new Set(result.rows.map(row => Number(row.id)));
    const missing = serviceIds.filter(id => !found.has(id));
    if (missing.length === 0) return true;
    res.status(400).json({
        success: false,
        error: 'Деяких послуг кошика немає в каталозі компанії. Приберіть їх і збережіть ще раз.',
        code: 'graduation_service_context_mismatch',
        details: { serviceIds: missing }
    });
    return false;
}

/**
 * The services of a quote as a buyer's separate copy saves them. A hidden service is refused unless the saved quote already has it.
 * `savedMinutes` is the length the service had then: a later change of the catalogue does not move an agreed programme.
 * The first business keeps its quotes as they are sent.
 */
async function servicesForSavedQuote(client, sent, saved, businessContext) {
    if (!isSeparateCopy() || !Array.isArray(sent)) return sent;
    const idOf = item => Number(item?.serviceId ?? item?.service_id ?? item?.id ?? item);
    const { rows } = await client.query(
        `SELECT id, name, duration_min, is_active FROM graduation_services
         WHERE id = ANY($1::int[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
         FOR SHARE`,
        [graduationServiceIdsFromPayload(sent), businessContext]
    );
    const before = new Map((Array.isArray(saved) ? saved : []).map(item => [idOf(item), item]));
    const hidden = rows.filter(row => row.is_active === false && !before.has(row.id));
    if (hidden.length) {
        const names = hidden.map(row => `«${row.name}»`).join(', ');
        throw new GraduationRefusal(409, 'graduation_service_hidden', hidden.length === 1
            ? `Послугу ${names} сховано з каталогу. Приберіть її з кошика й збережіть ще раз.`
            : `Послуги ${names} сховано з каталогу. Приберіть їх із кошика й збережіть ще раз.`, { serviceIds: hidden.map(row => row.id) });
    }
    const catalogue = new Map(rows.map(row => [row.id, row]));
    return sent.map(item => {
        const id = idOf(item);
        const savedMinutes = [item?.savedMinutes, before.get(id)?.savedMinutes, catalogue.get(id)?.duration_min]
            .find(value => Number.isInteger(value) && value >= 0 && value <= 1440) ?? 0;
        return { ...(item && typeof item === 'object' ? item : { serviceId: id }), savedMinutes };
    });
}

/** Only an active card of this business can be linked; an archived one is never picked up again. */
async function loadActiveGraduationCustomer(db, customerId, businessContext) {
    if (!isRowId(customerId)) return null;
    const result = await db.query(
        `SELECT id, name FROM customers
         WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
           AND archived_at IS NULL
         LIMIT 1`,
        [customerId, businessContext]
    );
    return result.rows[0] || null;
}

async function requireGraduationCustomerReference(customerId, businessContext, res) {
    if (!customerId || await loadActiveGraduationCustomer(pool, customerId, businessContext)) return true;
    res.status(400).json({
        success: false,
        field: 'customerId',
        error: 'Клієнта не знайдено або його картку архівовано. Виберіть клієнта зі списку.',
        code: 'graduation_customer_context_mismatch'
    });
    return false;
}

async function requireGraduationBookingReference(bookingId, businessContext, res) {
    if (!bookingId) return true;
    const result = await pool.query(
        `SELECT id FROM bookings
         WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
         LIMIT 1`,
        [bookingId, businessContext]
    );
    if (result.rows.length > 0) return true;
    res.status(400).json({
        success: false,
        error: 'Booking is not available in this business context',
        code: 'graduation_booking_context_mismatch'
    });
    return false;
}

function quoteInputIssue(input, create = false) {
    const has = key => Object.prototype.hasOwnProperty.call(input, key);
    if ((create || has('kidsCount')) && (!Number.isSafeInteger(input.kidsCount) || input.kidsCount < 1 || input.kidsCount > 99)) {
        return ['kidsCount', 'Кількість дітей має бути цілим числом від 1 до 99'];
    }
    if (has('discountPercent') && (!Number.isFinite(input.discountPercent) || input.discountPercent < 0 || input.discountPercent > 100)) {
        return ['discountPercent', 'Знижка має бути від 0 до 100%'];
    }
    for (const key of ['totalPerChild', 'totalAll', 'totalCost', 'totalProfit', 'profitMargin']) {
        if (has(key) && (!Number.isFinite(input[key]) || (input[key] < 0 && !['totalProfit', 'profitMargin'].includes(key)))) {
            return [key, 'Перевірте суму та склад послуг'];
        }
    }
    if (has('selectedServices')) {
        if (!Array.isArray(input.selectedServices)) return ['selectedServices', 'Потрібен перелік послуг'];
        for (const item of input.selectedServices) {
            const id = item?.serviceId ?? item?.service_id ?? item?.id ?? item;
            if (!['number', 'string'].includes(typeof id) || !/^\d+$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
                return ['selectedServices', 'Перевірте вибрані послуги'];
            }
            for (const field of ['price', 'overridePrice', 'override_price']) {
                if (Object.hasOwn(item, field) && !(field !== 'price' && item[field] === null)
                    && (!Number.isFinite(item[field]) || item[field] < 0)) {
                    return ['selectedServices', 'Ціна послуги має бути невід’ємним числом'];
                }
            }
        }
    }
    return null;
}

async function requireGraduationQuoteReferences(body, businessContext, res) {
    const input = body && typeof body === 'object' ? body : {};
    if (!await requireGraduationPackageReference(input.packageId || input.package_id || null, businessContext, res)) return false;
    if (!await requireGraduationServiceReferences(input.selectedServices || input.selected_services || [], businessContext, res)) return false;
    if (!await requireGraduationCustomerReference(input.customerId || input.customer_id || null, businessContext, res)) return false;
    return true;
}

// GET /api/graduation/settings — глобальні параметри
router.get('/settings', async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const result = await pool.query(
            `SELECT * FROM graduation_settings
             WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY key`,
            [businessContext]
        );
        const settings = {};
        for (const row of result.rows) {
            settings[row.key] = { value: row.value, label: row.label };
        }
        res.json(shapeGraduationRevenuePayload(settings, req));
    } catch (err) {
        log.error('Get settings error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/graduation/settings — оновити параметри (director/creator)
router.put('/settings', requireAction('manage_settings'), requireAction('view_revenue'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { settings } = req.body;
        if (!settings || typeof settings !== 'object') {
            return res.status(400).json({ error: 'settings object required' });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            for (const [key, value] of Object.entries(settings)) {
                if (typeof value !== 'number' || isNaN(value)) continue;
                await client.query(
                    `UPDATE graduation_settings
                     SET value = $1, updated_at = NOW()
                     WHERE key = $2 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
                    [value, key, businessContext]
                );
            }
            await client.query('COMMIT');
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }

        log.info(`Settings updated by ${req.user.username}`);

        // Catalog auto-task: if coefficient or markup changed, all formula packages affected
        for (const [key, value] of Object.entries(settings)) {
            if (key === 'coefficient' || key === 'markup') {
                try {
                    await onSettingsChanged(key, value, req.user.username, businessContext);
                } catch (e) {
                    log.error('onSettingsChanged error', e);
                }
            }
        }

        const result = await pool.query(
            `SELECT * FROM graduation_settings
             WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY key`,
            [businessContext]
        );
        const updated = {};
        for (const row of result.rows) {
            updated[row.key] = { value: row.value, label: row.label };
        }
        res.json(updated);
    } catch (err) {
        log.error('Update settings error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/services — каталог послуг
router.get('/services', async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const activeOnly = req.query.active !== 'false';
        const query = activeOnly
            ? `SELECT * FROM graduation_services WHERE is_active = true AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1 ORDER BY sort_order`
            : `SELECT * FROM graduation_services WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1 ORDER BY sort_order`;
        const result = await pool.query(query, [businessContext]);
        const pricingSettings = canViewGraduationRevenue(req) ? null : await loadGraduationPricingSettings(businessContext);
        res.json(result.rows.map(row => mapServiceRowForAccess(row, req, pricingSettings)));
    } catch (err) {
        log.error('List services error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

const GRADUATION_SERVICE_CATEGORIES = ['main', 'show', 'masterclass', 'neon', 'game', 'extra'];

/** What is wrong with a typed service: [field, message]. Only the fields that came are checked; a new service needs a name and a price. */
function serviceInputIssue(input, create = false) {
    const has = key => input[key] !== undefined && input[key] !== null;
    if ((create || has('name')) && (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 120)) {
        return ['name', 'Вкажіть назву до 120 символів'];
    }
    if (has('description') && (typeof input.description !== 'string' || input.description.length > 1000)) {
        return ['description', 'Опис має бути до 1000 символів'];
    }
    if ((create || has('pricePerChild')) && (typeof input.pricePerChild !== 'number' || !(input.pricePerChild >= 0 && input.pricePerChild <= 1000000))) {
        return ['pricePerChild', 'Ціна за дитину має бути числом від 0 до 1 000 000'];
    }
    if (has('durationMin') && (!Number.isInteger(input.durationMin) || input.durationMin < 0 || input.durationMin > 1440)) {
        return ['durationMin', 'Тривалість має бути цілим числом хвилин від 0 до 1440'];
    }
    if ((create || has('category')) && !GRADUATION_SERVICE_CATEGORIES.includes(input.category)) return ['category', 'Виберіть категорію зі списку'];
    if (has('isActive') && typeof input.isActive !== 'boolean') return ['isActive', 'Перевірте, чи показувати послугу'];
    return null;
}

/** A buyer's separate copy fills its catalogue on the screen, so what people type is checked there. */
function checkServiceInput(create) {
    return (req, res, next) => {
        if (!isSeparateCopy()) return next();
        const input = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const issue = serviceInputIssue(input, create);
        if (issue) return sendGraduationFailure(res, new GraduationRefusal(400, 'graduation_service_invalid', issue[1], { field: issue[0] }));
        for (const key of ['name', 'description']) if (typeof input[key] === 'string') input[key] = input[key].trim();
        req.body = input;
        return next();
    };
}

/** Names are unique within a company, hidden services included. */
function serviceFailure(err) {
    return err.code === '23505'
        ? new GraduationRefusal(409, 'graduation_service_exists', 'Послуга з такою назвою вже є. Якщо її сховано, поверніть її в каталог.', { field: 'name' })
        : err;
}

// POST /api/graduation/services — a new service. The first business keeps its own fixed catalogue.
router.post('/services', requireAction('manage_settings'), requireAction('view_revenue'), checkServiceInput(true), async (req, res) => {
    try {
        if (!isSeparateCopy()) {
            throw new GraduationRefusal(403, 'graduation_service_create_closed', 'Додавати послуги можна лише в окремій копії CRM.');
        }
        const businessContext = graduationBusinessContext(req);
        const { name, description = '', durationMin, pricePerChild, category } = req.body;
        const { rows: [created] } = await pool.query(
            `INSERT INTO graduation_services
                (name, description, duration_min, price_per_child, price_type, cost_type, category, sort_order, is_active, business_context)
             SELECT $1::text, $2::text, $3::int, $4::numeric, 'fixed', 'standard', $5::text, COALESCE(MAX(sort_order), 0) + 1, true, $6::text
             FROM graduation_services WHERE business_context = $6::text
             RETURNING *`,
            [name, description || '', durationMin || 0, pricePerChild, category, businessContext]
        );
        log.info(`Service ${created.id} created by ${req.user.username}`);
        res.status(201).json(mapServiceRow(created));
    } catch (err) {
        sendGraduationFailure(res, serviceFailure(err), 'Create service error');
    }
});

// PUT /api/graduation/services/:id — оновити послугу (director/creator)
router.put('/services/:id', requireAction('manage_settings'), requireRevenueForFinancialMutation, checkServiceInput(false), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { id } = req.params;
        const existing = await pool.query(
            `SELECT id FROM graduation_services
             WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
            [id, businessContext]
        );
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Service not found' });
        }

        const b = req.body;
        const result = await pool.query(
            `UPDATE graduation_services SET
                name = COALESCE($1, name),
                description = COALESCE($2, description),
                duration_min = COALESCE($3, duration_min),
                price_park = COALESCE($4, price_park),
                price_per_child = COALESCE($5, price_per_child),
                price_type = COALESCE($6, price_type),
                cost_host = COALESCE($7, cost_host),
                cost_costume = COALESCE($8, cost_costume),
                cost_balloons_per_kid = COALESCE($9, cost_balloons_per_kid),
                cost_aquagrim_per_kid = COALESCE($10, cost_aquagrim_per_kid),
                cost_print_per_kid = COALESCE($11, cost_print_per_kid),
                cost_design_per_kid = COALESCE($12, cost_design_per_kid),
                cost_delivery = COALESCE($13, cost_delivery),
                cost_ice = COALESCE($14, cost_ice),
                cost_other = COALESCE($15, cost_other),
                cost_box = COALESCE($16, cost_box),
                cost_markers = COALESCE($17, cost_markers),
                cost_solution = COALESCE($18, cost_solution),
                cost_cleaning = COALESCE($19, cost_cleaning),
                cost_drinks_per_kid = COALESCE($20, cost_drinks_per_kid),
                cost_type = COALESCE($21, cost_type),
                category = COALESCE($22, category),
                sort_order = COALESCE($23, sort_order),
                is_active = COALESCE($24, is_active),
                updated_at = NOW()
            WHERE id = $25 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $26 RETURNING *`,
            [
                b.name, b.description, b.durationMin, b.pricePark, b.pricePerChild,
                b.priceType, b.costHost, b.costCostume, b.costBalloonsPerKid,
                b.costAquagrimPerKid, b.costPrintPerKid, b.costDesignPerKid,
                b.costDelivery, b.costIce, b.costOther, b.costBox, b.costMarkers,
                b.costSolution, b.costCleaning, b.costDrinksPerKid, b.costType,
                b.category, b.sortOrder, b.isActive, id, businessContext
            ]
        );

        const updated = result.rows[0];
        log.info(`Service ${id} updated by ${req.user.username}`);

        // Catalog auto-task: if price changed, create task for affected packages
        if (b.pricePerChild !== undefined || b.pricePark !== undefined) {
            try {
                await onServicePriceChanged(id, req.user.username, businessContext);
            } catch (e) {
                log.error('onServicePriceChanged error', e);
            }
        }

        const pricingSettings = canViewGraduationRevenue(req) ? null : await loadGraduationPricingSettings(businessContext);
        res.json(mapServiceRowForAccess(updated, req, pricingSettings));
    } catch (err) {
        if (err.code === '23505') return sendGraduationFailure(res, serviceFailure(err), 'Update service error');
        log.error('Update service error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/packages — готові пакети (з цінами для каталогу)
router.get('/packages', async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const packages = await pool.query(
            `SELECT * FROM graduation_packages
             WHERE is_active = true AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY sort_order`,
            [businessContext]
        );
        const items = await pool.query(
            `SELECT pi.package_id, pi.service_id, pi.override_price,
                    s.name as service_name, s.price_park, s.price_per_child, s.duration_min,
                    s.description as service_description, s.category, s.price_type,
                    s.sort_order, s.timeline_visible, s.operation_kind
             FROM graduation_package_items pi
             JOIN graduation_services s ON s.id = pi.service_id
             WHERE COALESCE(pi.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
               AND COALESCE(s.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY s.sort_order`
            ,
            [businessContext]
        );

        const itemMap = {};
        const pricingSettings = await loadGraduationPricingSettings(businessContext);
        for (const item of items.rows) {
            if (!itemMap[item.package_id]) itemMap[item.package_id] = [];
            const catalogPrice = item.override_price || calculateCatalogPrice(item, pricingSettings);
            itemMap[item.package_id].push({
                serviceId: item.service_id,
                serviceName: item.service_name,
                overridePrice: item.override_price,
                pricePerChild: catalogPrice,
                durationMin: item.duration_min,
                description: item.service_description,
                category: item.category,
                ...(canViewGraduationRevenue(req) ? { priceType: item.price_type } : {}),
                sortOrder: item.sort_order,
                timelineVisible: item.timeline_visible !== false,
                operationKind: item.operation_kind || null
            });
        }

        const result = packages.rows.map(p => {
            const services = itemMap[p.id] || [];
            const totalPerChild = services.reduce((sum, s) => sum + parseFloat(s.pricePerChild || 0), 0);
            const totalDuration = services.reduce((sum, s) => sum + parseInt(s.durationMin || 0), 0);
            return {
                id: p.id,
                name: p.name,
                slug: p.slug,
                description: p.description || '',
                imageUrl: p.image_url || null,
                sortOrder: p.sort_order,
                minKids: p.min_kids || 7,
                maxKids: p.max_kids || 50,
                businessContext: p.business_context || DEFAULT_BUSINESS_CONTEXT,
                services,
                totalPerChild,
                totalDuration
            };
        });

        res.json(result);
    } catch (err) {
        log.error('List packages error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/packages/:slug — пакет з деталями
router.get('/packages/:slug', async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { slug } = req.params;
        const pkg = await pool.query(
            `SELECT * FROM graduation_packages
             WHERE slug = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
            [slug, businessContext]
        );
        if (pkg.rows.length === 0) {
            return res.status(404).json({ error: 'Package not found' });
        }

        const items = await pool.query(
            `SELECT s.*, pi.override_price
             FROM graduation_package_items pi
             JOIN graduation_services s ON s.id = pi.service_id
             WHERE pi.package_id = $1
               AND COALESCE(pi.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
               AND COALESCE(s.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             ORDER BY s.sort_order`,
            [pkg.rows[0].id, businessContext]
        );

        const pricingSettings = canViewGraduationRevenue(req) ? null : await loadGraduationPricingSettings(businessContext);
        res.json({
            id: pkg.rows[0].id,
            name: pkg.rows[0].name,
            slug: pkg.rows[0].slug,
            description: pkg.rows[0].description || '',
            imageUrl: pkg.rows[0].image_url || null,
            businessContext: pkg.rows[0].business_context || DEFAULT_BUSINESS_CONTEXT,
            services: items.rows.map(r => ({
                ...mapServiceRowForAccess(r, req, pricingSettings),
                overridePrice: r.override_price
            }))
        });
    } catch (err) {
        log.error('Get package error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

/** The key of one saving: a repeat gives the first result, the same key with other content is refused. */
function graduationReceipt(req, businessContext, kind, extra = {}) {
    const { requestId, ...content } = req.body || {};
    if (requestId === undefined || requestId === null) return null;
    if (typeof requestId !== 'string' || !/^[\w.-]{8,128}$/.test(requestId)) {
        throw new GraduationRefusal(400, 'graduation_request_invalid', 'Оновіть сторінку й збережіть ще раз.');
    }
    const hash = value => createHash('sha256').update(value).digest('hex');
    return {
        integrationId: `${kind}:` + hash(JSON.stringify([businessContext, req.user.id ?? req.user.username])),
        idempotencyKey: requestId,
        requestHash: hash(stableJsonStringify({ ...content, ...extra }))
    };
}

/** The first result of a repeated request, or null when this request is the first one. */
async function claimGraduationReceipt(client, receipt, conflictText) {
    if (!receipt) return null;
    try {
        const claim = await claimHermesIdempotencyKey({ ...receipt, pool: client });
        return claim.state === 'replay' ? claim.record.response_body : null;
    } catch (err) {
        if (err.code !== IDEMPOTENCY_KEY_CONFLICT) throw err;
        throw new GraduationRefusal(409, 'graduation_request_conflict', conflictText);
    }
}

async function storeGraduationReceipt(client, receipt, responseBody) {
    if (receipt && !await storeHermesIdempotencyResponse({ ...receipt, pool: client, responseStatus: 201, responseBody })) {
        throw new Error('Graduation receipt is missing');
    }
}

/** The next free number of this company and year. Saved numbers never change, a removed quote leaves its gap. */
async function nextGraduationQuoteNumber(client, businessContext) {
    const prefix = `GRAD-${getKyivDateStr().slice(0, 4)}-`;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', ['graduation-quote-number', businessContext + ':' + prefix]);
    const { rows } = await client.query(
        `SELECT COALESCE(MAX(SUBSTRING(quote_number FROM '^GRAD-[0-9]{4}-([0-9]{1,9})$')::int), 0) AS last
         FROM graduation_quotes
         WHERE quote_number LIKE $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [prefix + '%', businessContext]
    );
    return prefix + String(rows[0].last + 1).padStart(3, '0');
}

async function createGraduationQuote(client, body, receipt, user, businessContext) {
    const first = await claimGraduationReceipt(client, receipt, 'Цей кошик уже збережено з іншими умовами. Відкрийте список кошиків і перевірте його.');
    if (first) {
        const quote = await getQuoteRow(client, first.id, businessContext);
        if (!quote) throw new GraduationRefusal(409, 'graduation_quote_not_found', 'Цей кошик уже вилучено. Створіть новий.');
        return { quote, pack: await loadQuoteChildPack(client, quote, businessContext), replayed: true };
    }
    const selectedServices = await servicesForSavedQuote(client, body.selectedServices || [], [], businessContext);
    const quoteNumber = await nextGraduationQuoteNumber(client, businessContext);
    const result = await client.query(
        `INSERT INTO graduation_quotes
            (quote_number, customer_id, kids_count, discount_percent, selected_services,
             package_id, total_per_child, total_all, total_cost, total_profit,
             profit_margin, notes, created_by, event_date, event_start_time, event_end_time,
             event_time_mode, service_timing, business_context)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
        [quoteNumber, body.customerId || null, body.kidsCount, body.discountPercent || 0,
         JSON.stringify(selectedServices), body.packageId || null,
         body.totalPerChild || 0, body.totalAll || 0, body.totalCost || 0, body.totalProfit || 0,
         body.profitMargin || 0, body.notes || null, user.username, body.eventDate || null,
         body.eventStartTime || null, body.eventEndTime || null,
         ['manual', 'preset', 'floating'].includes(body.eventTimeMode) ? body.eventTimeMode : 'floating',
         JSON.stringify(Array.isArray(body.serviceTiming) ? body.serviceTiming : []), businessContext]
    );
    const pack = await ensureQuoteChildPack(client, result.rows[0], body, user.username, businessContext);
    const quote = await getQuoteRow(client, result.rows[0].id, businessContext);
    await storeGraduationReceipt(client, receipt, { id: quote.id });
    return { quote, pack, replayed: false };
}

// POST /api/graduation/quotes — створити конфігурацію
router.post('/quotes', requireGraduationWork, requireAction('view_revenue'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const body = req.body || {};
        const issue = quoteInputIssue(body, true);
        if (issue) throw new GraduationRefusal(400, 'graduation_quote_invalid', issue[1], { field: issue[0] });
        const receipt = graduationReceipt(req, businessContext, 'graduation-quote');
        if (!await requireGraduationQuoteReferences(body, businessContext, res)) return;

        const { quote, pack, replayed } = await inGraduationTransaction(client => (
            createGraduationQuote(client, body, receipt, req.user, businessContext)
        ));
        let opsAutomation;
        if (!replayed) {
            log.info(`Quote ${quote.quote_number} created by ${req.user.username}`);
            opsAutomation = await syncGraduationOpsSafe(quote.id, req.user, 'quote_create', businessContext);
        }
        const [mapped] = await mapQuotesForPage([quote], new Map([[String(quote.child_pack_id), pack]]), req, businessContext);
        res.status(replayed ? 200 : 201).json({ ...mapped, replayed, opsAutomation });
    } catch (err) {
        sendGraduationFailure(res, err, 'Create quote error');
    }
});

/** What the list shows next to a quote: its booking and, for people who work with customers, the customer's card. */
async function mapQuotesForPage(rows, packs, req, businessContext) {
    const bookings = await loadQuoteBookings(pool, rows, businessContext);
    const customerIds = pageCapabilityDecision(req.user, '/customers', 'GET').allowed
        ? [...new Set(rows.map(row => row.customer_id).filter(Boolean))] : [];
    const customers = new Map(customerIds.length ? (await pool.query(
        `SELECT id, name, archived_at FROM customers
         WHERE id = ANY($1::int[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [customerIds, businessContext]
    )).rows.map(row => [row.id, { id: row.id, name: row.name, archived: Boolean(row.archived_at) }]) : []);
    return rows.map(row => ({
        ...mapQuoteRow(row, packs.get(String(row.child_pack_id))),
        booking: mapQuoteBooking(row, bookings.get(row.booking_id)),
        customer: customers.get(row.customer_id) || null
    }));
}

// GET /api/graduation/quotes — список збережених конфігурацій
router.get('/quotes', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { status } = req.query;
        let query = `SELECT * FROM graduation_quotes WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`;
        const params = [businessContext];
        if (status) {
            query += ` AND status = $${params.length + 1}`;
            params.push(status);
        }
        query += ' ORDER BY created_at DESC, id DESC';
        const result = await pool.query(query, params);
        const packIds = result.rows.map(row => row.child_pack_id).filter(Boolean);
        let packsById = new Map();
        if (packIds.length) {
            const packs = await pool.query(
                `SELECT p.*, COUNT(c.id)::int AS children_count
                 FROM graduation_child_packs p
                 LEFT JOIN graduation_children c ON c.child_pack_id = p.id
                    AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                 WHERE p.id = ANY($1::int[])
                   AND COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                 GROUP BY p.id`,
                [packIds, businessContext]
            );
            packsById = new Map(packs.rows.map(row => [String(row.id), row]));
        }
        res.json(shapeGraduationRevenuePayload(await mapQuotesForPage(result.rows, packsById, req, businessContext), req));
    } catch (err) {
        log.error('List quotes error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/quotes/:id — деталі конфігурації
router.get('/quotes/:id', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const quote = await getGraduationQuoteOr404(req.params.id, res, businessContext);
        if (!quote) return;
        const pack = await loadQuoteChildPack(pool, quote, businessContext);
        const [mapped] = await mapQuotesForPage([quote], new Map([[String(quote.child_pack_id), pack]]), req, businessContext);
        res.json(shapeGraduationRevenuePayload(mapped, req));
    } catch (err) {
        log.error('Get quote error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

function touchesQuoteComposition(body) {
    return Object.keys(body).some(key => GRADUATION_QUOTE_FINANCIAL_MUTATION_KEYS.has(key));
}

function changesQuotePack(body) {
    return Boolean(body.childPack || body.childPackId || body.child_pack_id || body.diplomaContextText || body.wordingMode);
}

/** The quote keeps its ID and number; a change based on an outdated screen is refused, never merged silently. */
async function saveOpenedGraduationQuote(client, id, body, user, businessContext) {
    const quote = await lockQuoteRow(client, id, businessContext);
    const booking = (await loadQuoteBookings(client, [quote], businessContext)).get(quote.booking_id);
    if (isActiveQuoteBooking(booking)) throw quoteAlreadyBooked(booking);
    assertQuoteVersion(quote, body.updatedAt);
    const input = Array.isArray(body.selectedServices)
        ? { ...body, selectedServices: await servicesForSavedQuote(client, body.selectedServices, quote.selected_services, businessContext) } : body;
    const update = buildGraduationQuoteUpdate(input, id, businessContext);
    const saved = (await client.query(update.query, update.values)).rows[0];
    if (!changesQuotePack(body)) return { saved, pack: await loadQuoteChildPack(client, saved, businessContext) };
    const pack = await ensureQuoteChildPack(client, saved, body, user.username, businessContext);
    return { saved: await getQuoteRow(client, id, businessContext), pack };
}

// PUT /api/graduation/quotes/:id — оновити конфігурацію
router.put('/quotes/:id', requireGraduationWork, requireQuoteRevenueForFinancialMutation, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { id } = req.params;
        const existing = await getGraduationQuoteOr404(id, res, businessContext);
        if (!existing) return;

        const b = req.body || {};
        const issue = quoteInputIssue(b);
        if (issue) throw new GraduationRefusal(400, 'graduation_quote_invalid', issue[1], { field: issue[0] });
        // The saved customer may have been archived since: only a newly chosen one must be active.
        const { customerId, customer_id: legacyCustomerId, ...references } = b;
        const chosenCustomer = customerId || legacyCustomerId || null;
        if (String(chosenCustomer) !== String(existing.customer_id)) references.customerId = chosenCustomer;
        if (!await requireGraduationQuoteReferences(references, businessContext, res)) return;
        if (Object.prototype.hasOwnProperty.call(b, 'eventTimeMode')
            && b.eventTimeMode !== null
            && !['manual', 'preset', 'floating'].includes(b.eventTimeMode)) {
            return res.status(400).json({ error: 'Invalid eventTimeMode' });
        }
        if (Object.prototype.hasOwnProperty.call(b, 'serviceTiming')
            && b.serviceTiming !== null
            && !Array.isArray(b.serviceTiming)) {
            return res.status(400).json({ error: 'serviceTiming must be an array or null' });
        }

        let mapped;
        if (b.updatedAt || existing.booking_id || touchesQuoteComposition(b) || changesQuotePack(b)) {
            if (!b.updatedAt) {
                throw new GraduationRefusal(409, 'graduation_quote_version_required', 'Відкрийте кошик ще раз: його чинна версія невідома.');
            }
            const { saved, pack } = await inGraduationTransaction(client => saveOpenedGraduationQuote(client, id, b, req.user, businessContext));
            [mapped] = await mapQuotesForPage([saved], new Map([[String(saved.child_pack_id), pack]]), req, businessContext);
        } else {
            const update = buildGraduationQuoteUpdate(b, id, businessContext);
            const saved = (await pool.query(update.query, update.values)).rows[0];
            mapped = mapQuoteRow(saved, await loadQuoteChildPack(pool, saved, businessContext));
        }

        const opsAutomation = await syncGraduationOpsSafe(id, req.user, 'quote_update', businessContext);
        log.info(`Quote ${id} updated by ${req.user.username}`);
        res.json(shapeGraduationRevenuePayload({ ...mapped, opsAutomation }, req));
    } catch (err) {
        sendGraduationFailure(res, err, 'Update quote error');
    }
});

// PATCH /api/graduation/quotes/:id/status — змінити статус
router.patch('/quotes/:id/status', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { id } = req.params;
        const { status, updatedAt } = req.body || {};
        const validStatuses = ['draft', 'sent', 'approved', 'booked', 'cancelled'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
        }

        const saved = await inGraduationTransaction(async client => {
            const quote = await lockQuoteRow(client, id, businessContext);
            const booking = (await loadQuoteBookings(client, [quote], businessContext)).get(quote.booking_id);
            const booked = isActiveQuoteBooking(booking);
            // A repeated click finds the wanted state already saved.
            if (quote.status === status && (status !== 'booked' || booked)) return { quote, booking };
            if (booked) throw quoteAlreadyBooked(booking);
            if (status === 'booked') {
                throw new GraduationRefusal(409, 'graduation_quote_needs_booking',
                    'Статус «Заброньовано» з’являється разом із бронюванням. Скористайтеся кнопкою «Забронювати».');
            }
            assertQuoteVersion(quote, updatedAt);
            const result = await client.query(
                `UPDATE graduation_quotes
                 SET status = $1, updated_at = NOW()
                 WHERE id = $2 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
                 RETURNING *`,
                [status, quote.id, businessContext]
            );
            return { quote: result.rows[0], booking, changed: true };
        });

        let opsAutomation;
        if (saved.changed) {
            log.info(`Quote ${id} status → ${status} by ${req.user.username}`);
            opsAutomation = await syncGraduationOpsSafe(id, req.user, 'quote_status', businessContext);
        }
        res.json(shapeGraduationRevenuePayload({
            ...mapQuoteRow(saved.quote),
            booking: mapQuoteBooking(saved.quote, saved.booking),
            opsAutomation
        }, req));
    } catch (err) {
        sendGraduationFailure(res, err, 'Update quote status error');
    }
});

/** The saved programme: what really takes time, in the saved order and with the saved pauses. */
async function loadGraduationProgram(db, quote) {
    const timing = (Array.isArray(quote.service_timing) ? quote.service_timing : []).filter(Boolean);
    const starts = [quote.event_start_time, ...timing.map(item => item.startTime)].map(routeTimeToMinutes).filter(value => value !== null);
    const start = starts.length ? Math.min(...starts) : null;
    const segments = await buildGraduationSegmentsForQuote(db, quote, timing, start === null ? null : minutesToTime(start));
    return { timing, start, segments, duration: graduationSegmentExtent(segments) };
}

/** The whole programme moves to the chosen start. */
function moveServiceTiming(program, eventStart) {
    if (program.start === null) return program.timing;
    const move = value => {
        const minutes = routeTimeToMinutes(value);
        return minutes === null ? null : minutesToTime(minutes - program.start + eventStart);
    };
    return program.timing.map(item => ({ ...item, startTime: move(item.startTime), endTime: move(item.endTime) }));
}

/** The time of the event, or a refusal that names the field to correct. Nothing is stretched or cut silently. */
function planGraduationEvent(quote, program, input, businessContext) {
    const refuse = (field, code, error, { status = 400, details } = {}) => {
        throw new GraduationRefusal(status, code, error, { field, ...(details ? { details } : {}) });
    };
    const { date, time, endTime } = input;
    if (!validateDate(date)) refuse('date', 'graduation_booking_date_invalid', 'Виберіть дату випускного.');
    if (!validateTime(time)) refuse('time', 'graduation_booking_time_invalid', 'Вкажіть час початку.');
    const start = routeTimeToMinutes(time);
    const programEnd = start + program.duration;
    if (programEnd >= 24 * 60) refuse('time', 'graduation_booking_time_invalid', 'Програма закінчиться після опівночі. Виберіть раніший початок.');

    let end = endTime ? routeTimeToMinutes(endTime) : null;
    if (endTime) {
        if (end === null || end <= start) refuse('endTime', 'graduation_booking_end_invalid', 'Кінець має бути пізніше за початок.');
        if (end < programEnd) {
            refuse('endTime', 'graduation_booking_end_invalid',
                `Програма триває до ${minutesToTime(programEnd)}. Поставте пізніший кінець або змініть склад кошика.`,
                { details: { programEndTime: minutesToTime(programEnd) } });
        }
    } else {
        const [from, to] = [quote.event_start_time, quote.event_end_time].map(routeTimeToMinutes);
        const agreed = from !== null && to !== null && to > from ? to - from : 0;
        if (!agreed && !program.duration) refuse('endTime', 'graduation_booking_end_invalid', 'Вкажіть кінець: у програмі немає послуг із тривалістю.');
        end = start + Math.max(15, agreed, program.duration);
        if (end >= 24 * 60) refuse('endTime', 'graduation_booking_end_invalid', 'Подія закінчиться після опівночі. Вкажіть інший кінець.');
    }

    const today = getKyivDateStr();
    if (date < today && input.confirmedPastDate !== date) {
        refuse('date', 'graduation_booking_past', 'Ця дата вже минула. Підтвердьте, що записуєте подію, яка відбулася.',
            { status: 409, details: { confirmable: true } });
    }
    if (date === today && time < getKyivTimeStr()) {
        refuse('time', 'graduation_booking_past', `Час ${time} сьогодні вже минув. Виберіть пізніший початок.`, { status: 409 });
    }

    const duration = end - start;
    const workingHoursValidation = validateBookingWithinWorkingHours({ businessContext, date, time, duration }, { businessContext });
    if (!workingHoursValidation.valid) {
        const hours = workingHoursValidation.details?.workingHours;
        refuse(hours && (time < hours.start || time > hours.end) ? 'time' : 'endTime',
            workingHoursValidation.code || 'BOOKING_OUTSIDE_WORKING_HOURS',
            hours
                ? `Цього дня парк працює з ${hours.start} до ${hours.end}. Подія ${time}–${minutesToTime(end)} не вміщується.`
                : 'Подія не вміщується в робочі години. Перевірте дату й час.',
            { details: workingHoursValidation.details || null });
    }
    return { date, time, endTime: minutesToTime(end), start, duration };
}

function graduationBookingInput(source = {}) {
    const text = value => (typeof value === 'string' ? value.trim() : '');
    return {
        date: text(source.date),
        time: text(source.time),
        endTime: text(source.endTime),
        room: text(source.room) || null,
        roomResourceId: text(source.roomResourceId || source.room_resource_id) || null,
        lineId: text(source.lineId) || null,
        confirmedPastDate: text(source.confirmedPastDate) || null,
        updatedAt: source.updatedAt
    };
}

async function resolveGraduationRoom(client, businessContext, input) {
    const roomIdentity = { room: input.room, roomResourceId: input.roomResourceId };
    try {
        await canonicalizeBookingRoomResource(client, businessContext, roomIdentity, { required: true });
    } catch (err) {
        if (!String(err?.code || '').startsWith('ROOM_RESOURCE_')) throw err;
        const error = {
            ROOM_RESOURCE_REQUIRED: 'Виберіть кімнату для випускного.',
            ROOM_RESOURCE_INACTIVE: 'Цю кімнату вимкнено. Виберіть іншу.'
        }[err.code] || 'Кімнату не знайдено. Виберіть її зі списку.';
        throw new GraduationRefusal(err.statusCode || 400, err.code, error, { field: 'room', details: err.details || null });
    }
    return { name: roomIdentity.room, resourceId: roomIdentity.roomResourceId };
}

/** An event without a host has a line of its own, so two such events never block each other. */
const withoutHostLine = bookingId => `graduation-${bookingId}`;

/** The same lines that the timeline shows as hosts: no service or old room lines, only people who work that day. */
const isGraduationHostLine = line => line.id !== BANQUET_SERVICE_LINE_ID && !/^room-/i.test(line.id)
    && !line.isUnavailable && line.assignmentAllowed !== false;

async function resolveGraduationHost(client, businessContext, date, lineId) {
    if (!lineId) return null;
    const host = (await getAnimatorTimelineLines(date, client)).find(line => String(line.id) === lineId);
    if (!host || !isGraduationHostLine(host)) {
        throw new GraduationRefusal(409, 'graduation_host_unavailable',
            'Цього ведучого немає в графіку на вибрану дату. Виберіть іншого або призначте пізніше.', { field: 'host' });
    }
    await client.query(
        `INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (business_context, date, line_id) DO NOTHING`,
        [businessContext, date, lineId, host.name, host.color || null, host.fromSheet === true]
    );
    return { lineId, name: host.name };
}

/** Everything of one booking, in one transaction: any refusal or failure leaves the quote as it was. */
async function bookGraduationQuote(client, id, input, user, businessContext) {
    const q = await lockQuoteRow(client, id, businessContext);
    if (q.status === 'cancelled') {
        throw new GraduationRefusal(409, 'graduation_quote_cancelled', 'Кошик скасовано. Поверніть його в роботу або створіть копію.');
    }
    const existing = (await loadQuoteBookings(client, [q], businessContext)).get(q.booking_id);
    if (isActiveQuoteBooking(existing)) {
        const hostLine = existing.line_id === withoutHostLine(existing.id) ? null : existing.line_id;
        const length = input.endTime ? durationBetweenTimes(input.time, input.endTime) : existing.duration;
        const same = existing.date === input.date && existing.time === input.time && existing.duration === length && hostLine === input.lineId
            && (existing.room_resource_id === input.roomResourceId || (!input.roomResourceId && existing.room === input.room));
        if (!same) throw quoteAlreadyBooked(existing);
        return { quote: q, booking: existing, replayed: true };
    }
    assertQuoteVersion(q, input.updatedAt);

    const program = await loadGraduationProgram(client, q);
    const event = planGraduationEvent(q, program, input, businessContext);
    const customer = q.customer_id ? await loadActiveGraduationCustomer(client, q.customer_id, businessContext) : null;
    if (q.customer_id && !customer) {
        throw new GraduationRefusal(409, 'graduation_customer_unavailable',
            'Картку клієнта цього кошика архівовано або вилучено. Відкрийте кошик і виберіть клієнта.', { field: 'customer' });
    }
    const room = await resolveGraduationRoom(client, businessContext, input);
    const host = await resolveGraduationHost(client, businessContext, event.date, input.lineId);

    await lockBookingConflictResources(client, [{
        date: event.date, lineId: host?.lineId, room: room.name, roomResourceId: room.resourceId
    }], businessContext);
    if (host) {
        const conflict = await checkServerConflicts(client, event.date, host.lineId, event.time, event.duration, null, businessContext);
        if (conflict.overlap) {
            throw new GraduationRefusal(409, 'graduation_host_busy',
                conflict.unavailable ? `${host.name} не працює весь цей час. Виберіть іншого ведучого або інший час.`
                    : `${host.name} уже має подію о ${conflict.conflictWith?.time}. Виберіть іншого ведучого або інший час.`,
                { field: 'host' });
        }
    }
    const occupied = await checkRoomConflict(client, event.date, room.name, event.time, event.duration,
        { candidateBooking: { roomResourceId: room.resourceId } }, businessContext);
    if (occupied) {
        throw new GraduationRefusal(409, 'graduation_room_busy',
            `Кімната «${room.name}» зайнята з ${occupied.time}. Виберіть іншу кімнату або інший час.`, { field: 'room' });
    }

    let programName = 'Індивідуальний випускний';
    if (q.package_id) {
        const pkg = await client.query(
            `SELECT name FROM graduation_packages
             WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
            [q.package_id, businessContext]
        );
        if (pkg.rows.length > 0) programName = `Випускний: ${pkg.rows[0].name}`;
    }
    const pack = await ensureQuoteChildPack(client, q, {}, user.username, businessContext);
    const serviceTiming = moveServiceTiming(program, event.start);
    const graduationTimelineItems = await buildGraduationTimelineItemsForQuote(client, q, serviceTiming);
    const graduationSegments = program.segments;
    const bookingId = await generateBookingNumber(client);
    const lineId = host ? host.lineId : withoutHostLine(bookingId);
    // bookings.price holds whole hryvnias; the exact agreed sum stays in quotePrice.
    const price = Math.round(q.total_all || 0);
    const inserted = await client.query(
        `INSERT INTO bookings (id, business_context, date, time, line_id, room, room_resource_id, program_name, label, kids_count,
            customer_id, notes, price, category, duration, status, extra_data, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'graduation', $14, 'confirmed', $15, $16)
         RETURNING *`,
        [bookingId, businessContext, event.date, event.time, lineId, room.name, room.resourceId,
         programName.slice(0, 100), (q.package_id ? programName : 'Випускний').slice(0, 100), q.kids_count,
         customer?.id || null, q.notes || null, price, event.duration, JSON.stringify({
             quoteId: q.id,
             quoteNumber: q.quote_number,
             quotePrice: q.total_all,
             services: q.selected_services,
             serviceTiming,
             graduationTimelineItems,
             graduationSegments,
             graduationPackageSegments: graduationSegments,
             eventStartTime: event.time,
             eventEndTime: event.endTime,
             eventTimeMode: 'manual',
             kidsCount: q.kids_count,
             packageId: q.package_id,
             childPackId: pack?.id || null,
             childPackName: pack?.name || null,
             diplomaContextText: childPackContextText(pack),
             diplomaWordingMode: pack?.wording_mode || 'standard',
             ...(host ? { timelineIdentity: {
                 businessContext, resourceId: host.lineId, lineId: host.lineId, resourceType: 'animator',
                 resourceName: host.name, lineName: host.name, source: 'graduation_quote'
             } } : {})
         }), user.username]
    );
    const booking = inserted.rows[0];

    if (customer) {
        await client.query(
            `UPDATE customers SET first_visit = LEAST(COALESCE(first_visit, $1::date), $1::date), updated_at = NOW()
             WHERE id = $2 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
            [event.date, customer.id, businessContext]
        );
    }
    await syncBookingFinanceInTransaction(client, booking, { createdBy: user.username, label: 'Graduation booking finance creation' });
    if (pack?.id) {
        await client.query(
            `UPDATE graduation_child_packs
             SET booking_id = $1, graduation_quote_id = COALESCE(graduation_quote_id, $2), updated_at = NOW()
             WHERE id = $3 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4`,
            [bookingId, q.id, pack.id, businessContext]
        );
        await client.query(
            `UPDATE graduation_children
             SET booking_id = $1, graduation_quote_id = COALESCE(graduation_quote_id, $2), updated_at = NOW()
             WHERE child_pack_id = $3 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4`,
            [bookingId, q.id, pack.id, businessContext]
        );
    }
    const updated = await client.query(
        `UPDATE graduation_quotes
         SET status = 'booked', booking_id = $1, event_date = $2, event_start_time = $3, event_end_time = $4,
             event_time_mode = 'manual', service_timing = $5, updated_at = NOW()
         WHERE id = $6 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $7
         RETURNING *`,
        [bookingId, event.date, event.time, event.endTime, JSON.stringify(serviceTiming), q.id, businessContext]
    );
    await insertHistory(client, {
        businessContext, action: 'create', username: user.username, data: { ...mapBookingRowWithVersion(booking), source: 'graduation_quote' }
    });
    // The team hears about it like about any other new booking, once.
    await publishInTransaction(client, 'booking.created', {
        booking_id: booking.id, business_context: businessContext, date: booking.date, time: booking.time, room: booking.room,
        program_code: booking.program_code, program_name: booking.program_name, status: booking.status,
        price: booking.price || 0, kids_count: booking.kids_count, created_by: booking.created_by
    }, 'booking', booking.id, `booking_created_${booking.id}`);
    return { quote: updated.rows[0], booking, replayed: false };
}

function rejectUnsupportedBookingConversion(res, businessContext) {
    const bookingConversion = graduationBookingConversionStatus(businessContext);
    if (!bookingConversion.supported) {
        res.status(409).json({
            success: false,
            error: bookingConversion.error,
            code: bookingConversion.code,
            businessContext: bookingConversion.businessContext
        });
        return true;
    }
    return false;
}

// POST /api/graduation/quotes/:id/booking — створити бронювання
router.post('/quotes/:id/booking', requireGraduationWork, requireAction('view_revenue'), async (req, res) => {
    const businessContext = graduationBusinessContext(req);
    if (rejectUnsupportedBookingConversion(res, businessContext)) return;
    try {
        const input = graduationBookingInput(req.body);
        const { quote, booking, replayed } = await inGraduationTransaction(client => (
            bookGraduationQuote(client, req.params.id, input, req.user, businessContext)
        ));
        let opsAutomation;
        if (!replayed) {
            log.info(`Booking ${booking.id} created from quote ${quote.quote_number} by ${req.user.username}`);
            broadcastBookingEvent('booking:created', mapBookingRowWithVersion(booking), req.user.id?.toString(), { businessContext })
                ?.catch?.(err => log.warn(`Booking ${booking.id} was not announced to open pages: ${err.message}`));
            processBookingAutomation(mapBookingRowWithVersion(booking))
                .catch(err => log.error(`Automation failed (non-blocking): ${err.message}`));
            opsAutomation = await syncGraduationOpsSafe(quote.id, req.user, 'quote_booking', businessContext);
        }
        res.status(replayed ? 200 : 201).json({
            success: true,
            bookingId: booking.id,
            quoteNumber: quote.quote_number,
            replayed,
            quote: { ...mapQuoteRow(quote), booking: mapQuoteBooking(quote, booking) },
            opsAutomation
        });
    } catch (err) {
        sendGraduationFailure(res, err, 'Create booking from quote error');
    }
});

// GET /api/graduation/quotes/:id/booking-options — вільні кімнати й ведучі для бронювання
router.get('/quotes/:id/booking-options', requireGraduationWork, requireAction('view_revenue'), async (req, res) => {
    const businessContext = graduationBusinessContext(req);
    if (rejectUnsupportedBookingConversion(res, businessContext)) return;
    try {
        const quote = await getGraduationQuoteOr404(req.params.id, res, businessContext);
        if (!quote) return;
        const input = graduationBookingInput(req.query);
        const program = await loadGraduationProgram(pool, quote);
        let event = null;
        let issue = null;
        try {
            event = planGraduationEvent(quote, program, input, businessContext);
        } catch (err) {
            if (!(err instanceof GraduationRefusal)) throw err;
            const { success, ...reason } = err.body;
            issue = reason;
        }
        const start = validateTime(input.time) ? routeTimeToMinutes(input.time) : null;
        res.json({
            quoteId: quote.id,
            updatedAt: quote.updated_at,
            program: {
                duration: program.duration,
                endTime: start === null || start + program.duration >= 24 * 60 ? null : minutesToTime(start + program.duration)
            },
            event: event && { date: event.date, time: event.time, endTime: event.endTime, duration: event.duration },
            issue,
            ...(await graduationBookingResources(quote, event || input, req.user, businessContext))
        });
    } catch (err) {
        sendGraduationFailure(res, err, 'Graduation booking options error');
    }
});

/** Rooms and hosts of the day with their free time. Other events are shown as busy time only. */
async function graduationBookingResources(quote, event, user, businessContext) {
    if (!validateDate(event.date)) return { rooms: [], hosts: [] };
    const timed = Boolean(event.duration);
    const availability = await timelineResourceAvailability(pool, {
        actor: user,
        context: businessContext,
        type: 'room',
        date: event.date,
        time: timed ? event.time : '00:00',
        duration: event.duration || 1,
        capacity: quote.kids_count
    });
    const rooms = availability.resources.map(room => ({
        id: room.resourceId,
        name: room.name,
        capacity: room.capacity || null,
        free: timed ? !room.occupied : null,
        tooSmall: !room.capacityAvailable,
        busy: room.dayBookings.map(item => ({
            time: item.time, endTime: minutesToTime(routeTimeToMinutes(item.time) + (Number(item.duration) || 0))
        }))
    }));
    const hosts = [];
    for (const line of await getAnimatorTimelineLines(event.date, pool)) {
        if (!isGraduationHostLine(line)) continue;
        const conflict = timed
            ? await checkServerConflicts(pool, event.date, String(line.id), event.time, event.duration, null, businessContext)
            : null;
        hosts.push({
            id: String(line.id),
            name: line.name,
            shift: line.shiftStart && line.shiftEnd ? `${line.shiftStart}–${line.shiftEnd}` : null,
            free: conflict && !conflict.overlap,
            busyFrom: conflict?.overlap && !conflict.unavailable ? conflict.conflictWith?.time || null : null
        });
    }
    const freeFirst = (a, b) => Number(b.free) - Number(a.free);
    return { rooms: rooms.sort((a, b) => freeFirst(a, b) || Number(a.tooSmall) - Number(b.tooSmall)), hosts: hosts.sort(freeFirst) };
}

async function ensureDefaultDiplomaTemplate(businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const existing = await pool.query(
        `SELECT * FROM graduation_diploma_templates
         WHERE is_active = true AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
         ORDER BY is_default DESC, id ASC LIMIT 1`,
        [businessContext]
    );
    if (existing.rows.length > 0) return existing.rows[0];

    const t = DEFAULT_DIPLOMA_TEMPLATE;
    const inserted = await pool.query(
        `INSERT INTO graduation_diploma_templates
            (code, name, is_default, title_text, subtitle_text, footer_text, principal_name,
             principal_role, palette_json, layout_json, artwork_image_url, is_active, business_context)
         VALUES ($1,$2,true,$3,$4,$5,$6,$7,$8,$9,$10,true,$11)
         ON CONFLICT (business_context, code) DO UPDATE SET is_active = true, is_default = true, updated_at = NOW()
         RETURNING *`,
        [
            t.code, t.name, t.titleText, t.subtitleText, t.footerText, t.principalName,
            t.principalRole, JSON.stringify(t.palette), JSON.stringify(t.layout), t.artworkImageUrl, businessContext
        ]
    );
    return inserted.rows[0];
}

async function getGraduationQuoteOr404(id, res, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const quote = isRowId(id) ? await getQuoteRow(pool, id, businessContext) : null;
    if (!quote) {
        res.status(404).json({ success: false, code: 'graduation_quote_not_found', error: 'Кошик не знайдено. Оновіть список.' });
        return null;
    }
    return quote;
}

async function loadDiplomaChildren(db, quoteId, childPackId, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const result = await db.query(
        `SELECT * FROM graduation_children
         WHERE (graduation_quote_id = $1 OR child_pack_id = $2)
           AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
         ORDER BY sort_order ASC, id ASC`,
        [quoteId, childPackId, businessContext]
    );
    return result.rows.map(mapChildRow);
}

/** The children of a quote and what their diplomas have in common. Looking changes nothing. */
async function loadDiplomas(id, businessContext, { needsChildren = false } = {}) {
    const quote = isRowId(id) ? await getQuoteRow(pool, id, businessContext) : null;
    if (!quote) throw new GraduationRefusal(404, 'graduation_quote_not_found', 'Кошик не знайдено. Оновіть список.');
    const pack = await loadQuoteChildPack(pool, quote, businessContext);
    const children = await loadDiplomaChildren(pool, quote.id, pack?.id || null, businessContext);
    if (needsChildren && !children.length) {
        throw new GraduationRefusal(400, 'graduation_roster_empty', 'У списку ще немає дітей. Додайте їх, потім друкуйте.');
    }
    const context = mapQuoteRow(quote, pack);
    // The year on a diploma is the year of the event: a moved booking moves it too.
    const booking = (await loadQuoteBookings(pool, [quote], businessContext)).get(quote.booking_id);
    if (isActiveQuoteBooking(booking)) context.eventDate = booking.date;
    return { quote, pack, children, context };
}

/** The list as it is now, closed for other changes until this one is saved. */
async function lockGraduationRoster(client, quoteId, user, businessContext) {
    const quote = await lockQuoteRow(client, quoteId, businessContext);
    const pack = await ensureQuoteChildPack(client, quote, {}, user.username, businessContext);
    // Two quotes may share one list.
    await client.query('SELECT id FROM graduation_child_packs WHERE id = $1 FOR UPDATE', [pack.id]);
    return { quote, pack, children: await loadDiplomaChildren(client, quote.id, pack.id, businessContext) };
}

const graduationListGone = () => new GraduationRefusal(404, 'graduation_list_not_found', 'Цього списку дітей уже немає. Оновіть сторінку.');

/** The line of the list stands on every diploma: it has to fit there. */
function graduationListInput(input) {
    if ((input.diplomaContextText || '').length <= CHILD_LIMITS.classLabel) return input;
    throw new GraduationRefusal(400, 'graduation_list_invalid', `Рядок на дипломі довший за ${CHILD_LIMITS.classLabel} символів.`, { field: 'diplomaContextText' });
}

const graduationChildGone = () => new GraduationRefusal(404, 'graduation_child_not_found', 'Цієї дитини вже немає у списку.');

function graduationChildInput(body) {
    const [issue] = childInputIssues(body || {});
    if (issue) throw new GraduationRefusal(400, 'graduation_child_invalid', issue[1], { field: issue[0] });
    return normalizeChildInput(body || {});
}

/** A changed diploma has to be saved to PDF again. */
const diplomaStatusAfterChange = status => (['printed', 'exported'].includes(status) ? 'generated' : status);

const lastSortOrder = children => Math.max(0, ...children.map(child => Number(child.sortOrder) || 0));

async function insertGraduationChild(client, { quote, pack }, child, sortOrder, sourceMode, businessContext) {
    const result = await client.query(
        `INSERT INTO graduation_children
            (graduation_quote_id, booking_id, full_name, first_name, last_name, gender, gender_source,
             gender_confidence, class_label, custom_wish, auto_wish, final_wish,
             diploma_title_override, diploma_status, sort_order, child_pack_id, source_mode, business_context)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING *`,
        [
            quote.id, quote.booking_id || null, child.fullName, child.firstName, child.lastName,
            child.gender, child.genderSource, child.genderConfidence, child.classLabel || null,
            child.customWish || null, child.autoWish || null, child.finalWish || null,
            child.diplomaTitleOverride || null, child.diplomaStatus, sortOrder, pack.id, sourceMode, businessContext
        ]
    );
    return result.rows[0];
}

/** Adds the new children of a checked list. A name that is already there is skipped unless its line was chosen as a namesake. */
async function importGraduationChildren(client, quoteId, rows, allowed, receipt, user, businessContext) {
    const first = await claimGraduationReceipt(client, receipt, 'Цей список уже надіслано з іншим вибором. Перевірте список дітей і почніть додавання знову.');
    if (first) return { ...first, replayed: true };
    const roster = await lockGraduationRoster(client, quoteId, user, businessContext);
    const marked = markRosterMatches(rows, roster.children);
    const isWanted = row => allowed.has(row.line) || (!row.match && row.repeatOf === null);
    const children = [];
    let sortOrder = lastSortOrder(roster.children);
    for (const row of marked.filter(isWanted)) {
        sortOrder += 1;
        children.push(mapChildRow(await insertGraduationChild(client, roster, row, sortOrder, 'import', businessContext)));
    }
    // The result outlives the list: it names no child, so that a removed child does not stay here.
    const result = {
        imported: children.length,
        skipped: marked.filter(row => !isWanted(row)).map(({ line, match, repeatOf }) => ({ line, childId: match?.id ?? null, repeatOf }))
    };
    await storeGraduationReceipt(client, receipt, result);
    return { ...result, children, replayed: false };
}

async function markDiplomaExport(quoteId, templateId, exportKind, childrenCount, username, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    await pool.query(
        `INSERT INTO graduation_diploma_exports
            (graduation_quote_id, template_id, export_kind, children_count, created_by, business_context)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [quoteId, templateId || null, exportKind, childrenCount || 0, username || null, businessContext]
    );
}

function safeExportFilename(value, fallback = 'graduation_diplomas') {
    const clean = String(value || fallback)
        .replace(/[^\w.-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    return clean || fallback;
}

// GET /api/graduation/diploma/template — default diploma template
// GET /api/graduation/child-packs - reusable graduation child lists
router.get('/child-packs', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { quoteId, includeArchived } = req.query;
        const where = [];
        const params = [businessContext];
        where.push(`COALESCE(p.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`);
        if (!['1', 'true', 'yes'].includes(String(includeArchived || '').toLowerCase())) {
            where.push('p.is_archived = false');
        }
        if (quoteId) {
            params.push(quoteId);
            where.push(`(p.graduation_quote_id = $${params.length} OR p.id = (SELECT child_pack_id FROM graduation_quotes WHERE id = $${params.length} AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1))`);
        }
        const result = await pool.query(
            `SELECT p.*, COUNT(c.id)::int AS children_count
             FROM graduation_child_packs p
             LEFT JOIN graduation_children c ON c.child_pack_id = p.id
                AND COALESCE(c.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
             GROUP BY p.id
             ORDER BY p.updated_at DESC, p.id DESC`,
            params
        );
        res.json(result.rows.map(row => mapChildPackRow(row)));
    } catch (err) {
        log.error('List graduation child packs error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/child-packs', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const input = graduationListInput(normalizeChildPackInput(req.body || {}));
        const quoteId = req.body?.quoteId || req.body?.graduationQuoteId || req.body?.graduation_quote_id || null;
        const bookingId = req.body?.bookingId || req.body?.booking_id || null;
        if (!await requireGraduationBookingReference(bookingId, businessContext, res)) return;
        const pack = await inGraduationTransaction(async client => {
            if (!quoteId) return createChildPack(client, input, { bookingId, username: req.user.username, businessContext });
            const quote = await lockQuoteRow(client, quoteId, businessContext);
            // The list that was made together with the quote has no name yet: the children in it get the named list, not an empty one.
            const current = await loadQuoteChildPack(client, quote, businessContext);
            if (current && !printableLabel(current.name) && current.graduation_quote_id === quote.id) {
                await updateChildPack(client, current.id, input, businessContext);
                return linkPackToQuote(client, current.id, quote.id, { bookingId: quote.booking_id || null, businessContext });
            }
            const created = await createChildPack(client, input, {
                quoteId: quote.id, bookingId: bookingId || quote.booking_id || null, username: req.user.username, businessContext
            });
            return linkPackToQuote(client, created.id, quote.id, { bookingId: quote.booking_id || null, businessContext });
        });
        const opsAutomation = quoteId ? await syncGraduationOpsSafe(quoteId, req.user, 'child_pack_create', businessContext) : null;
        res.status(201).json({ ...mapChildPackRow(pack), opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Create graduation child pack error');
    }
});

router.get('/child-packs/:packId', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const pack = await getChildPackById(pool, req.params.packId, businessContext);
        if (!pack) throw graduationListGone();
        const rows = await pool.query(
            `SELECT * FROM graduation_children
             WHERE child_pack_id = $1
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             ORDER BY sort_order ASC, id ASC`,
            [pack.id, businessContext]
        );
        res.json({ pack: mapChildPackRow(pack), children: rows.rows.map(mapChildRow) });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Get graduation child pack error');
    }
});

router.put('/child-packs/:packId', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const body = req.body?.childPack || req.body?.pack || req.body || {};
        const updated = await inGraduationTransaction(async client => {
            const { packId } = req.params;
            if (isRowId(packId)) await client.query('SELECT id FROM graduation_child_packs WHERE id = $1 FOR UPDATE', [packId]);
            const current = await getChildPackById(client, packId, businessContext);
            if (!current) throw graduationListGone();
            assertVersion(current, body.updatedAt, 'graduation_list_changed', 'Цей список уже змінили в іншому вікні. Нижче чинні дані: повторіть зміну.');
            // What was not sent stays; the label of the place is put together again from its parts.
            const input = graduationListInput(normalizeChildPackInput({ ...mapChildPackRow(current), institutionLabel: undefined, ...body }, { name: current.name }));
            const saved = await updateChildPack(client, current.id, input, businessContext);
            const line = childPackContextText(current);
            const changedLine = line !== childPackContextText(saved);
            if (changedLine || current.wording_mode !== saved.wording_mode) {
                // A copy of the previous line in a child follows the list; the diplomas have to be saved to PDF again.
                await client.query(
                    `UPDATE graduation_children SET
                        class_label = CASE WHEN class_label = $2 THEN NULL ELSE class_label END,
                        diploma_status = CASE WHEN diploma_status IN ('printed', 'exported') THEN 'generated' ELSE diploma_status END,
                        updated_at = NOW()
                     WHERE child_pack_id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3`,
                    [current.id, changedLine ? line : null, businessContext]
                );
            }
            return getChildPackById(client, current.id, businessContext);
        });
        const quoteId = updated.graduation_quote_id || null;
        const opsAutomation = quoteId ? await syncGraduationOpsSafe(quoteId, req.user, 'child_pack_update', businessContext) : null;
        res.json({ ...mapChildPackRow(updated), opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Update graduation child pack error');
    }
});

router.post('/child-packs/:packId/link-quote', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const quoteId = req.body?.quoteId || req.body?.graduationQuoteId || req.body?.graduation_quote_id;
        const { quote, pack } = await inGraduationTransaction(async client => {
            const locked = await lockQuoteRow(client, quoteId, businessContext);
            const linked = await linkPackToQuote(client, req.params.packId, locked.id, { bookingId: locked.booking_id || null, businessContext });
            if (!linked) throw graduationListGone();
            return { quote: await getQuoteRow(client, locked.id, businessContext), pack: linked };
        });
        const opsAutomation = await syncGraduationOpsSafe(quote.id, req.user, 'child_pack_link', businessContext);
        res.json(shapeGraduationRevenuePayload({ pack: mapChildPackRow(pack), quote: mapQuoteRow(quote, pack), opsAutomation }, req));
    } catch (err) {
        return sendGraduationFailure(res, err, 'Link graduation child pack error');
    }
});

router.get('/diploma/template', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const row = await ensureDefaultDiplomaTemplate(businessContext);
        res.json(toCamelTemplate(row));
    } catch (err) {
        log.error('Get diploma template error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PATCH /api/graduation/diploma/template — update default diploma copy/settings
router.patch('/diploma/template', requireAction('manage_settings'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const current = await ensureDefaultDiplomaTemplate(businessContext);
        const b = req.body || {};
        const result = await pool.query(
            `UPDATE graduation_diploma_templates SET
                name = COALESCE($1, name),
                title_text = COALESCE($2, title_text),
                subtitle_text = COALESCE($3, subtitle_text),
                footer_text = COALESCE($4, footer_text),
                principal_name = COALESCE($5, principal_name),
                principal_role = COALESCE($6, principal_role),
                palette_json = COALESCE($7, palette_json),
                layout_json = COALESCE($8, layout_json),
                artwork_image_url = $9,
                updated_at = NOW()
             WHERE id = $10 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $11 RETURNING *`,
            [
                b.name || null,
                b.titleText || b.title_text || null,
                b.subtitleText || b.subtitle_text || null,
                b.footerText || b.footer_text || null,
                b.principalName || b.principal_name || null,
                b.principalRole || b.principal_role || null,
                b.palette ? JSON.stringify(b.palette) : null,
                b.layout ? JSON.stringify(b.layout) : null,
                b.artworkImageUrl || b.artwork_image_url || null,
                current.id,
                businessContext
            ]
        );
        res.json(toCamelTemplate(result.rows[0]));
    } catch (err) {
        log.error('Patch diploma template error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/quotes/:id/children — diploma roster
router.get('/quotes/:id/children', requireGraduationWork, async (req, res) => {
    try {
        const { pack, children, context } = await loadDiplomas(req.params.id, graduationBusinessContext(req));
        const summary = {
            total: children.length,
            needsGenderReview: children.filter(c => c.genderSource !== 'manual' && c.genderSource !== 'imported').length,
            customWishes: children.filter(c => !!c.customWish).length,
            generated: children.filter(c => ['generated', 'printed', 'exported'].includes(c.diplomaStatus)).length,
            repeatedNames: repeatedChildNames(children),
            childPackId: pack?.id || null,
            diplomaContextText: childPackContextText(pack),
            wordingMode: pack?.wording_mode || 'standard'
        };
        res.json(shapeGraduationRevenuePayload({ quote: context, pack: mapChildPackRow(pack), children, summary }, req));
    } catch (err) {
        return sendGraduationFailure(res, err, 'List graduation children error');
    }
});

// POST /api/graduation/quotes/:id/children — add child to diploma roster
router.post('/quotes/:id/children', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const child = graduationChildInput(req.body);
        const saved = await inGraduationTransaction(async client => {
            const roster = await lockGraduationRoster(client, req.params.id, req.user, businessContext);
            const namesake = roster.children.find(item => childNameKey(item.fullName) === childNameKey(child.fullName));
            if (namesake && req.body.allowNamesake !== true) {
                throw new GraduationRefusal(409, 'graduation_child_exists',
                    `У списку вже є ${[namesake.fullName, namesake.classLabel].filter(Boolean).join(', ')}.`,
                    { details: { id: namesake.id, fullName: namesake.fullName, classLabel: namesake.classLabel } });
            }
            return insertGraduationChild(client, roster, child, lastSortOrder(roster.children) + 1, 'manual', businessContext);
        });
        const opsAutomation = await syncGraduationOpsSafe(req.params.id, req.user, 'child_create', businessContext);
        res.status(201).json({ ...mapChildRow(saved), opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Create graduation child error');
    }
});

// POST /api/graduation/quotes/:id/children/import — a pasted list. `preview` only checks it; saving takes all lines or none.
router.post('/quotes/:id/children/import', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const body = req.body || {};
        const rows = parseRosterImport(body.text || body.roster);
        if (!rows.length) throw new GraduationRefusal(400, 'graduation_roster_empty', 'Вставте список: один рядок — одна дитина.');
        if (rows.length > ROSTER_MAX_ROWS) {
            throw new GraduationRefusal(400, 'graduation_roster_too_long', `За один раз можна додати до ${ROSTER_MAX_ROWS} дітей. Розділіть список на частини.`);
        }
        if (body.preview === true) {
            const { children } = await loadDiplomas(req.params.id, businessContext);
            return res.json({ preview: true, rows: markRosterMatches(rows, children) });
        }
        const broken = rows.filter(row => row.issues.length);
        if (broken.length) {
            throw new GraduationRefusal(400, 'graduation_roster_invalid',
                `Нікого не додано. Виправте ${broken.length === 1 ? 'рядок' : 'рядки'} ${broken.map(row => row.line).join(', ')}.`, { details: { rows: broken } });
        }
        const receipt = graduationReceipt(req, businessContext, 'graduation-roster', { quoteId: req.params.id });
        const allowed = new Set((Array.isArray(body.allow) ? body.allow : []).map(Number));
        const result = await inGraduationTransaction(client => (
            importGraduationChildren(client, req.params.id, rows, allowed, receipt, req.user, businessContext)
        ));
        const opsAutomation = await syncGraduationOpsSafe(req.params.id, req.user, 'children_import', businessContext);
        res.status(result.imported && !result.replayed ? 201 : 200).json({ ...result, opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Import graduation children error');
    }
});

// PUT /api/graduation/quotes/:id/children/:childId — update roster child
router.put('/quotes/:id/children/:childId', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const input = graduationChildInput(req.body);
        const saved = await inGraduationTransaction(async client => {
            const { quote, pack, children } = await lockGraduationRoster(client, req.params.id, req.user, businessContext);
            const current = children.find(item => String(item.id) === req.params.childId);
            if (!current) throw graduationChildGone();
            assertVersion({ updated_at: current.updatedAt }, req.body.updatedAt, 'graduation_child_changed',
                'Дані цієї дитини вже змінили в іншому вікні. Нижче чинний список: перевірте його й повторіть зміну.');
            const child = { ...input, id: current.id, autoWish: current.autoWish };
            if (child.autoWish && !keepsAutoWish(child)) {
                child.autoWish = pickWish(child, new Set(children.filter(item => item !== current).map(item => item.autoWish)), children.indexOf(current));
            }
            child.finalWish = child.customWish || child.autoWish || null;
            const reprint = ['fullName', 'classLabel', 'finalWish', 'diplomaTitleOverride'].some(key => (child[key] || '') !== (current[key] || ''));
            const result = await client.query(
                `UPDATE graduation_children SET
                    booking_id = COALESCE($1, booking_id),
                    child_pack_id = COALESCE($16, child_pack_id),
                    full_name = $2,
                    first_name = $3,
                    last_name = $4,
                    gender = $5,
                    gender_source = $6,
                    gender_confidence = $7,
                    class_label = $8,
                    custom_wish = $9,
                    auto_wish = $10,
                    final_wish = $11,
                    diploma_title_override = $12,
                    diploma_status = $13,
                    updated_at = NOW()
                 WHERE id = $14
                   AND (graduation_quote_id = $15 OR child_pack_id = $16)
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $17
                 RETURNING *`,
                [
                    quote.booking_id || null, child.fullName, child.firstName, child.lastName,
                    child.gender, child.genderSource, child.genderConfidence, child.classLabel || null,
                    child.customWish || null, child.autoWish || null, child.finalWish,
                    child.diplomaTitleOverride || null, reprint ? diplomaStatusAfterChange(current.diplomaStatus) : current.diplomaStatus,
                    current.id, quote.id, pack.id, businessContext
                ]
            );
            return result.rows[0];
        });
        const opsAutomation = await syncGraduationOpsSafe(req.params.id, req.user, 'child_update', businessContext);
        res.json({ ...mapChildRow(saved), opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Update graduation child error');
    }
});

// DELETE /api/graduation/quotes/:id/children/:childId — remove roster child
router.delete('/quotes/:id/children/:childId', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const quote = await getGraduationQuoteOr404(req.params.id, res, businessContext);
        if (!quote) return;
        const result = isRowId(req.params.childId) ? await pool.query(
            `DELETE FROM graduation_children
             WHERE id = $1
               AND (graduation_quote_id = $2 OR child_pack_id = $3)
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $4
             RETURNING id`,
            [req.params.childId, quote.id, quote.child_pack_id || null, businessContext]
        ) : { rows: [] };
        if (result.rows.length === 0) throw graduationChildGone();
        const opsAutomation = await syncGraduationOpsSafe(req.params.id, req.user, 'child_delete', businessContext);
        res.json({ success: true, opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Delete graduation child error');
    }
});

// POST /api/graduation/quotes/:id/children/wishes — wishes for the children that have none, without repeats while the texts last
router.post('/quotes/:id/children/wishes', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const updated = await inGraduationTransaction(async client => {
            const { children } = await lockGraduationRoster(client, req.params.id, req.user, businessContext);
            const used = new Set();
            const kept = new Set(children.filter(child => keepsAutoWish(child) && !used.has(child.autoWish) && used.add(child.autoWish)));
            const changed = [];
            for (const [index, child] of children.entries()) {
                const autoWish = kept.has(child) ? child.autoWish : pickWish(child, used, index);
                const finalWish = child.customWish || autoWish;
                if (autoWish === child.autoWish && finalWish === child.finalWish && child.diplomaStatus !== 'draft') continue;
                const status = child.diplomaStatus === 'draft' ? 'generated'
                    : finalWish === child.finalWish ? child.diplomaStatus : diplomaStatusAfterChange(child.diplomaStatus);
                const result = await client.query(
                    `UPDATE graduation_children SET
                        auto_wish = $1,
                        final_wish = $2,
                        diploma_status = $3,
                        updated_at = NOW()
                     WHERE id = $4 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $5
                     RETURNING *`,
                    [autoWish, finalWish, status, child.id, businessContext]
                );
                changed.push(mapChildRow(result.rows[0]));
            }
            return changed;
        });
        const opsAutomation = await syncGraduationOpsSafe(req.params.id, req.user, 'children_wishes', businessContext);
        res.json({ updated: updated.length, children: updated, opsAutomation });
    } catch (err) {
        return sendGraduationFailure(res, err, 'Generate diploma wishes error');
    }
});

// GET /api/graduation/quotes/:id/diplomas/preview — single diploma HTML preview
router.get('/quotes/:id/diplomas/preview', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { children, context } = await loadDiplomas(req.params.id, businessContext);
        const template = toCamelTemplate(await ensureDefaultDiplomaTemplate(businessContext));
        const childId = req.query.childId;
        const shown = childId ? children.filter(child => String(child.id) === String(childId)) : children.slice(0, 1);
        if (childId && !shown.length) throw graduationChildGone();
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(buildDiplomaDocument(shown, template, context, { title: 'Перегляд диплома' }));
    } catch (err) {
        return sendGraduationFailure(res, err, 'Diploma preview error');
    }
});

// GET /api/graduation/quotes/:id/diplomas/export/pdf — ready multi-page PDF with all diplomas
router.get('/quotes/:id/diplomas/export/pdf', requireGraduationWork, requireAction('export_data'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { quote, children, context } = await loadDiplomas(req.params.id, businessContext, { needsChildren: true });
        const templateRow = await ensureDefaultDiplomaTemplate(businessContext);
        const template = toCamelTemplate(templateRow);
        const flag = value => ['1', 'true', 'yes'].includes(String(value || '').toLowerCase());
        const wantsHtml = flag(req.query.html) || ['html', 'print'].includes(String(req.query.format || '').toLowerCase());
        const file = wantsHtml
            ? buildDiplomaDocument(children, template, context, { autoPrint: flag(req.query.print), title: `Дипломи ${quote.quote_number || quote.id}` })
            : await buildDiplomaPdfBuffer(children, template, context);
        await markDiplomaExport(quote.id, templateRow.id, 'pdf_batch', children.length, req.user.username, businessContext);
        // Only the children that are in this file.
        await pool.query(
            `UPDATE graduation_children
             SET diploma_status = 'exported', updated_at = NOW()
             WHERE id = ANY($1::int[]) AND diploma_status IN ('draft', 'generated')
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
            [children.map(child => child.id), businessContext]
        );
        if (wantsHtml) {
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            return res.send(file);
        }
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${safeExportFilename(quote.quote_number || quote.id)}_diplomas.pdf"`);
        res.setHeader('Content-Length', file.length);
        res.send(file);
    } catch (err) {
        return sendGraduationFailure(res, err, 'Diploma PDF export error');
    }
});

// GET /api/graduation/quotes/:id/diplomas/export/csv — roster CSV
router.get('/quotes/:id/diplomas/export/csv', requireGraduationWork, requireAction('export_data'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { quote, children, context } = await loadDiplomas(req.params.id, businessContext, { needsChildren: true });
        const templateRow = await ensureDefaultDiplomaTemplate(businessContext);
        await markDiplomaExport(quote.id, templateRow.id, 'csv', children.length, req.user.username, businessContext);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="graduation_children_${safeExportFilename(quote.quote_number || quote.id)}.csv"`);
        res.send(buildRosterCsv(children, context));
    } catch (err) {
        return sendGraduationFailure(res, err, 'Diploma CSV export error');
    }
});

// GET /api/graduation/quotes/:id/diplomas/export/xlsx — roster XLSX
router.get('/quotes/:id/diplomas/export/xlsx', requireGraduationWork, requireAction('export_data'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { quote, children, context } = await loadDiplomas(req.params.id, businessContext, { needsChildren: true });
        const workbook = new ExcelJS.Workbook();
        workbook.creator = 'Event Genix';
        const sheet = workbook.addWorksheet('Дипломи');
        sheet.columns = ROSTER_EXPORT_COLUMNS.map(column => ({ ...column }));
        sheet.getRow(1).font = { bold: true };
        sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEADCA8' } };
        // Every value is written as text: a name that begins with «=» stays a name.
        for (const child of rosterTable(children, context)) sheet.addRow(child);
        sheet.eachRow((row) => {
            row.alignment = { vertical: 'top', wrapText: true };
        });
        const file = await workbook.xlsx.writeBuffer();
        const templateRow = await ensureDefaultDiplomaTemplate(businessContext);
        await markDiplomaExport(quote.id, templateRow.id, 'xlsx', children.length, req.user.username, businessContext);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="graduation_children_${safeExportFilename(quote.quote_number || quote.id)}.xlsx"`);
        res.send(Buffer.from(file));
    } catch (err) {
        return sendGraduationFailure(res, err, 'Diploma XLSX export error');
    }
});

// GET /api/graduation/quotes/:id/diplomas/print-sheet — roster print sheet
router.get('/quotes/:id/diplomas/print-sheet', requireGraduationWork, requireAction('export_data'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { quote, children, context } = await loadDiplomas(req.params.id, businessContext, { needsChildren: true });
        const templateRow = await ensureDefaultDiplomaTemplate(businessContext);
        await markDiplomaExport(quote.id, templateRow.id, 'print_sheet', children.length, req.user.username, businessContext);
        const autoPrint = ['1', 'true', 'yes'].includes(String(req.query.print || '').toLowerCase());
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(buildRosterPrintSheet(children, context, { autoPrint }));
    } catch (err) {
        return sendGraduationFailure(res, err, 'Diploma print sheet error');
    }
});

const durationText = minutes => [Math.floor(minutes / 60) && `${Math.floor(minutes / 60)} год`, minutes % 60 && `${minutes % 60} хв`].filter(Boolean).join(' ');

const childrenText = count => countText(count, ['дитина', 'дитини', 'дітей']);

/** What was agreed in the quote. The catalogue adds only descriptions: its later names, lengths and removals change nothing. */
async function loadGraduationProposal(db, q, businessContext) {
    const program = await loadGraduationProgram(db, q);
    const booking = (await loadQuoteBookings(db, [q], businessContext)).get(q.booking_id);
    const booked = isActiveQuoteBooking(booking);
    // A quote without a date has only a default start, which the client was never offered.
    const date = booked ? booking.date : graduationDateText(q.event_date);
    const start = date ? routeTimeToMinutes(booked ? booking.time : q.event_start_time) : null;
    const agreedEnd = routeTimeToMinutes(q.event_end_time);
    const length = booked ? booking.duration
        : start !== null && agreedEnd !== null && agreedEnd > start ? agreedEnd - start : program.duration;

    const selected = (Array.isArray(q.selected_services) ? q.selected_services : [])
        .map(item => (item && typeof item === 'object' ? item : { serviceId: item }));
    const idOf = item => Number(item.serviceId ?? item.service_id ?? item.id);
    const { rows } = await db.query(
        `SELECT id, name, description, duration_min FROM graduation_services
         WHERE id = ANY($1::int[]) AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
        [selected.map(idOf).filter(Number.isSafeInteger), businessContext]
    );
    const catalogue = new Map(rows.map(row => [row.id, row]));
    const timing = new Map((start === null ? program.timing : moveServiceTiming(program, start)).map(item => [idOf(item), item]));
    const positions = selected.map(item => {
        const known = catalogue.get(idOf(item));
        const time = timing.get(idOf(item));
        const minutes = Number(time?.durationMin ?? item.savedMinutes ?? item.durationMin ?? known?.duration_min) || 0;
        return {
            name: item.name || known?.name || 'Послуга',
            description: known?.description || '',
            start: start === null ? null : routeTimeToMinutes(time?.startTime),
            when: [start !== null && time?.startTime && time?.endTime ? `${time.startTime}–${time.endTime}` : '', minutes ? durationText(minutes) : '']
                .filter(Boolean).join(' · ')
        };
    });
    // By the clock; what has no time of its own, such as the entry, closes the list.
    if (start !== null) positions.sort((a, b) => (a.start ?? 24 * 60) - (b.start ?? 24 * 60));
    return {
        positions,
        when: date ? [new Date(`${date}T12:00:00Z`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
            start === null ? '' : length ? `${minutesToTime(start)}–${minutesToTime(start + length)}` : `початок о ${minutesToTime(start)}`]
            .filter(Boolean).join(', ') : '',
        duration: length ? durationText(length) : ''
    };
}

// GET /api/graduation/quotes/:id/proposal — генерація КП (HTML)
// Query-token support for window.open lives in middleware/apiAuthBoundary.js.
router.get('/quotes/:id/proposal', requireGraduationWork, requireAction('export_data'), requireAction('view_revenue'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const presentation = graduationBusinessPresentation(businessContext, req.user);
        const { id } = req.params;
        const q = await getGraduationQuoteOr404(id, res, businessContext);
        if (!q) return;
        const proposal = await loadGraduationProposal(pool, q, businessContext);

        let packageName = 'Індивідуальний випускний';
        if (q.package_id) {
            const pkg = await pool.query(
                `SELECT name FROM graduation_packages
                 WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2`,
                [q.package_id, businessContext]
            );
            if (pkg.rows.length > 0) packageName = pkg.rows[0].name;
        }

        const html = `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Комерційна пропозиція — ${_escH(packageName)}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:'Nunito',sans-serif;background:#0D0D0D;color:#fff;padding:40px 20px;overflow-wrap:anywhere}
.proposal{max-width:800px;margin:0 auto;background:linear-gradient(135deg,rgba(30,30,30,0.95),rgba(20,20,20,0.98));border-radius:24px;padding:48px;border:1px solid rgba(201,168,76,0.3)}
h1{font-size:28px;color:#C9A84C;text-align:center;margin-bottom:8px}
.subtitle{text-align:center;color:#999;margin-bottom:32px;font-size:16px}
.info-row{display:flex;justify-content:space-between;padding:12px 0;border-bottom:1px solid rgba(255,255,255,0.08)}
.info-row:last-child{border-bottom:none}
.info-label{color:#999;font-size:14px}
.info-value{font-weight:700;font-size:14px}
.services-list{margin:24px 0}
.services-list h2{font-size:20px;color:#C9A84C;margin-bottom:16px}
.service-item{background:rgba(255,255,255,0.04);border-radius:12px;padding:16px;margin-bottom:12px;border:1px solid rgba(255,255,255,0.06)}
.service-item h3{font-size:16px;margin-bottom:6px;display:flex;flex-wrap:wrap;gap:4px 16px;justify-content:space-between}
.service-item h3 span{color:#C9A84C}
.service-item p{color:#aaa;font-size:13px;line-height:1.5}
.total-block{background:linear-gradient(135deg,rgba(201,168,76,0.15),rgba(201,168,76,0.05));border-radius:16px;padding:24px;margin-top:24px;border:1px solid rgba(201,168,76,0.3);text-align:center}
.total-block .price{font-size:36px;font-weight:900;color:#C9A84C}
.total-block .per-child{font-size:18px;color:#fff;margin-top:8px}
.total-block .duration{color:#999;margin-top:8px;font-size:14px}
.footer{text-align:center;margin-top:32px;color:#666;font-size:13px}
.footer a{color:#C9A84C}
.print{display:block;min-height:44px;margin:24px auto 0;padding:10px 24px;border:0;border-radius:12px;background:#C9A84C;color:#0D0D0D;font:inherit;font-weight:700;cursor:pointer}
.print:focus-visible{outline:3px solid #fff;outline-offset:3px}
@media (max-width:520px){body{padding:12px}.proposal{padding:24px 16px}}
@page{size:A4;margin:14mm}
@media print{body{padding:0;background:#fff;color:#222}.proposal{max-width:none;padding:0;border:none;background:none;box-shadow:none}h1,.services-list h2,.service-item h3 span,.total-block .price{color:#6b5314}.subtitle,.service-item p,.total-block .duration,.footer{color:#444}.total-block .per-child{color:#222}.service-item{background:none;border-color:#ccc;break-inside:avoid}.total-block{background:none;border-color:#C9A84C;break-inside:avoid}.print{display:none}}
</style>
</head>
<body>
<div class="proposal">
<h1>${_escH(presentation.proposalTitle)}</h1>
<p class="subtitle">${_escH(packageName)} — ${childrenText(q.kids_count)}${proposal.when ? `<br>${_escH(proposal.when)}` : ''}</p>

<div class="services-list">
<h2>Програма свята</h2>
${proposal.positions.map(item => `
<div class="service-item">
<h3>${_escH(item.name)} <span>${_escH(item.when)}</span></h3>
<p>${_escH(item.description)}</p>
</div>`).join('')}
</div>

<div class="total-block">
<div class="price">${formatUAH(q.total_all)}</div>
<div class="per-child">${formatUAH(q.total_all / q.kids_count)} у середньому за дитину</div>
${q.discount_percent > 0 ? `<div style="color:#4CAF50;margin-top:4px">Знижку ${Number(q.discount_percent).toLocaleString('uk-UA')}% враховано</div>` : ''}
${proposal.duration ? `<div class="duration">Тривалість: ${proposal.duration}</div>` : ''}
</div>

<div class="footer">
<p>${_escH(presentation.proposalFooter)}</p>
<p>Пропозиція ${_escH(q.quote_number)} від ${new Date(q.created_at).toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv' })}</p>
</div>
<button type="button" class="print" onclick="window.print()">Друк або PDF</button>
</div>
</body>
</html>`;

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    } catch (err) {
        log.error('Generate proposal error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/analytics — статистика (#46, #47, #48)
router.get('/analytics', requireGraduationWork, requireAction('graduation.analytics.view'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        // #46: Service popularity
        const popularityResult = await pool.query(`
            SELECT s.value->>'serviceId' as service_id,
                   s.value->>'name' as service_name,
                   COUNT(*) as usage_count
            FROM graduation_quotes q,
                 jsonb_array_elements(q.selected_services) s
            WHERE q.status != 'cancelled'
              AND COALESCE(q.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            GROUP BY s.value->>'serviceId', s.value->>'name'
            ORDER BY usage_count DESC
        `, [businessContext]);

        const totalQuotes = await pool.query(
            `SELECT COUNT(*) FROM graduation_quotes
             WHERE status != 'cancelled' AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`,
            [businessContext]
        );
        const total = parseInt(totalQuotes.rows[0].count) || 1;

        const popularity = popularityResult.rows.map(r => ({
            serviceId: parseInt(r.service_id),
            serviceName: r.service_name,
            count: parseInt(r.usage_count),
            percentage: Math.round(parseInt(r.usage_count) / total * 100)
        }));

        // #47: Average check
        const avgResult = await pool.query(`
            SELECT
                COALESCE(AVG(total_per_child), 0) as avg_per_child,
                COALESCE(AVG(total_all), 0) as avg_total,
                COALESCE(AVG(kids_count), 0) as avg_kids,
                COUNT(*) as total_quotes
            FROM graduation_quotes
            WHERE status IN ('approved', 'booked')
              AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
        `, [businessContext]);
        const avg = avgResult.rows[0];

        // #48: Conversion funnel
        const funnelResult = await pool.query(`
            SELECT status, COUNT(*) as cnt
            FROM graduation_quotes
            WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
            GROUP BY status
        `, [businessContext]);
        const funnel = {};
        let totalAll = 0;
        for (const r of funnelResult.rows) {
            funnel[r.status] = parseInt(r.cnt);
            totalAll += parseInt(r.cnt);
        }

        res.json(shapeGraduationRevenuePayload({
            popularity,
            averageCheck: {
                perChild: Math.round(parseFloat(avg.avg_per_child)),
                total: Math.round(parseFloat(avg.avg_total)),
                avgKids: Math.round(parseFloat(avg.avg_kids)),
                totalQuotes: parseInt(avg.total_quotes)
            },
            funnel: {
                total: totalAll,
                draft: funnel.draft || 0,
                sent: funnel.sent || 0,
                approved: funnel.approved || 0,
                booked: funnel.booked || 0,
                cancelled: funnel.cancelled || 0,
                conversionRate: totalAll > 0 ? Math.round((funnel.booked || 0) / totalAll * 100) : 0
            }
        }, req));
    } catch (err) {
        log.error('Analytics error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/graduation/customers/search — пошук клієнтів (#26)
router.get('/customers/search', requireGraduationWork, async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const { q } = req.query;
        if (!q || q.length < 2) return res.json([]);

        if (!pageCapabilityDecision(req.user, '/customers', 'GET').allowed) {
            return res.status(403).json({ success: false, error: 'Пошук клієнтів недоступний' });
        }
        const search = buildCustomerSearchQuery({
            query: q, businessContext, user: req.user, limit: 10, includeSocialIdentities: false
        });
        if (!search) return res.json([]);
        const { rows } = await pool.query(search.sql, search.params);
        return res.json(rows.map(({ id, name, phone }) => ({ id, name, phone })));
    } catch {
        return res.status(500).json({ success: false, error: 'Не вдалося виконати пошук клієнтів' });
    }
});

/** Kopecks are shown when there are any: a rounded sum would not match the agreed one. */
function formatUAH(amount) {
    const value = Math.round((Number(amount) || 0) * 100) / 100;
    return value.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

// --- Catalog auto-tasks on price changes ---

/** The art director prints the catalog; without one the task stays with the person who changed the price. */
async function catalogTaskOwner(username, businessContext) {
    const artDirector = await resolveFirstUserByRoles(pool, ['art_director'], businessContext);
    if (!artDirector) return { assigned_to: username };
    return { owner_user_id: artDirector.id, assigned_to: artDirector.name || artDirector.username };
}

async function onServicePriceChanged(serviceId, username, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const packages = await pool.query(`
        SELECT DISTINCT gp.name, gp.slug
        FROM graduation_packages gp
        JOIN graduation_package_items gpi ON gpi.package_id = gp.id
        WHERE gpi.service_id = $1
          AND gp.is_active = true
          AND COALESCE(gp.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
          AND COALESCE(gpi.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
    `, [serviceId, businessContext]);

    const owner = packages.rows.length ? await catalogTaskOwner(username, businessContext) : {};
    for (const pkg of packages.rows) {
        await getTaskEngine().createTask({
            businessContext,
            title: `Каталог: оновити та надрукувати сторінку "${pkg.name}"`,
            description: `Ціна послуги змінилась. Потрібно оновити каталог та роздрукувати оновлену сторінку пакету "${pkg.name}".`,
            ...owner,
            priority: 'high',
            category: 'admin',
            created_by: username,
            source_type: 'graduation_catalog',
            source_id: `${businessContext}:service_price:${serviceId}:${pkg.slug || pkg.name}`,
            duplicateMode: 'skip'
        });
        log.info(`Catalog task created for package "${pkg.name}" (price change)`);
    }
}

async function onSettingsChanged(key, newValue, username, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const packages = await pool.query(`
        SELECT DISTINCT gp.name, gp.slug
        FROM graduation_packages gp
        JOIN graduation_package_items gpi ON gpi.package_id = gp.id
        JOIN graduation_services gs ON gs.id = gpi.service_id
        WHERE gs.price_type = 'formula'
          AND gp.is_active = true
          AND COALESCE(gp.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
          AND COALESCE(gpi.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
          AND COALESCE(gs.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
    `, [businessContext]);

    const owner = packages.rows.length ? await catalogTaskOwner(username, businessContext) : {};
    for (const pkg of packages.rows) {
        await getTaskEngine().createTask({
            businessContext,
            title: `Каталог: оновити та надрукувати сторінку "${pkg.name}"`,
            description: `Глобальний параметр "${key}" змінився (нове значення: ${newValue}). Формульні ціни перераховані. Потрібно оновити каталог та роздрукувати оновлену сторінку.`,
            ...owner,
            priority: 'high',
            category: 'admin',
            created_by: username,
            source_type: 'graduation_catalog',
            source_id: `${businessContext}:settings:${key}:${pkg.slug || pkg.name}`,
            duplicateMode: 'skip'
        });
        log.info(`Catalog task created for package "${pkg.name}" (${key} changed)`);
    }
}

// GET /api/graduation/catalog/export — print-ready HTML catalog
// Query-token support for window.open lives in middleware/apiAuthBoundary.js.
router.get('/catalog/export', requireGraduationWork, requireAction('export_data'), async (req, res) => {
    try {
        const businessContext = graduationBusinessContext(req);
        const presentation = graduationBusinessPresentation(businessContext, req.user);
        const pkgResult = await pool.query(
            `SELECT * FROM graduation_packages
             WHERE is_active = true AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY sort_order`,
            [businessContext]
        );
        const packageSlug = String(req.query.package || req.query.pkg || '').trim();
        const packageRows = packageSlug
            ? pkgResult.rows.filter(pkg => String(pkg.slug) === packageSlug)
            : pkgResult.rows;
        if (packageSlug && packageRows.length === 0) {
            return res.status(404).send('Package not found');
        }
        const itemsResult = await pool.query(
            `SELECT pi.package_id, pi.service_id, pi.override_price,
                    s.name as service_name, s.price_per_child, s.duration_min,
                    s.description as service_description, s.category, s.price_type, s.price_park
             FROM graduation_package_items pi
             JOIN graduation_services s ON s.id = pi.service_id
             WHERE COALESCE(pi.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
               AND COALESCE(s.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY s.sort_order`
            ,
            [businessContext]
        );

        // Get settings for formula prices
        const settingsResult = await pool.query(
            `SELECT * FROM graduation_settings
             WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
             ORDER BY key`,
            [businessContext]
        );
        const gradSettings = {};
        for (const row of settingsResult.rows) {
            gradSettings[row.key] = row.value;
        }
        const coefficient = gradSettings.coefficient || 6;
        const markup = gradSettings.markup || 1.15;

        function calcFormulaPrice(pricePark) {
            if (!pricePark) return 0;
            return Math.ceil(pricePark / coefficient * markup / 10) * 10;
        }

        function getPrice(item) {
            if (item.override_price) return item.override_price;
            if (item.price_type === 'formula' && item.price_park) return calcFormulaPrice(item.price_park);
            return item.price_per_child || 0;
        }

        const itemMap = {};
        for (const item of itemsResult.rows) {
            if (!itemMap[item.package_id]) itemMap[item.package_id] = [];
            itemMap[item.package_id].push(item);
        }

        // Fetch catalog_description for services
        const catalogDescResult = await pool.query(
            `SELECT id, catalog_description FROM graduation_services
             WHERE catalog_description IS NOT NULL
               AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1`,
            [businessContext]
        );
        const catalogDescMap = {};
        for (const row of catalogDescResult.rows) catalogDescMap[row.id] = row.catalog_description;
        for (const items of Object.values(itemMap)) {
            for (const item of items) {
                item.catalog_description = catalogDescMap[item.service_id] || null;
            }
        }

        // Package theme colors for premium catalog
        const THEMES = {
            'best-dj': { bg1:'#e8d0f0',bg2:'#d4b8e8',bg3:'#c0a0d8', accent:'#9333ea', accentLight:'rgba(147,51,234,0.15)', heroGrad:'linear-gradient(135deg,#8e24aa,#e040fb)', emoji:'🎧' },
            'super-party': { bg1:'#f0e0c0',bg2:'#e8d4a8',bg3:'#d8c490', accent:'#C9A84C', accentLight:'rgba(201,168,76,0.15)', heroGrad:'linear-gradient(135deg,#C9A84C,#e8c84c)', emoji:'🎉' },
            'science-party': { bg1:'#c8d8f0',bg2:'#b0c8e8',bg3:'#98b8d8', accent:'#3B82F6', accentLight:'rgba(59,130,246,0.15)', heroGrad:'linear-gradient(135deg,#3B82F6,#60a5fa)', emoji:'🧪' },
            'handmade-party': { bg1:'#b8e8d0',bg2:'#a0d8c0',bg3:'#88c8b0', accent:'#10B981', accentLight:'rgba(16,185,129,0.15)', heroGrad:'linear-gradient(135deg,#059669,#34d399)', emoji:'✂️' },
            'pizza-party': { bg1:'#f0e8c0',bg2:'#e8dca0',bg3:'#dcd088', accent:'#f59e0b', accentLight:'rgba(245,158,11,0.15)', heroGrad:'linear-gradient(135deg,#d97706,#fbbf24)', emoji:'🍕' },
            'squid-game': { bg1:'#f0c8c8',bg2:'#e8b0b0',bg3:'#d89898', accent:'#ef4444', accentLight:'rgba(239,68,68,0.15)', heroGrad:'linear-gradient(135deg,#dc2626,#f87171)', emoji:'🦑' },
            'neon-party': { bg1:'#e8c0e0',bg2:'#d8a8d0',bg3:'#c890c0', accent:'#ec4899', accentLight:'rgba(236,72,153,0.15)', heroGrad:'linear-gradient(135deg,#db2777,#f472b6)', emoji:'💜' },
        };

        function fmtDurationHours(totalMin) {
            const hours = totalMin / 60;
            if (hours === Math.floor(hours)) return String(Math.floor(hours));
            return hours.toFixed(1).replace('.0', '');
        }

        function durationUnit(totalMin) {
            if (totalMin >= 120) return 'ГОДИНИ';
            if (totalMin >= 60) return 'ГОДИНА';
            return 'ХВ';
        }

        const packagePages = packageRows.map(p => {
            const items = itemMap[p.id] || [];
            const totalPrice = items.reduce((sum, i) => sum + getPrice(i), 0);
            const totalDuration = items.reduce((sum, i) => sum + (i.duration_min || 0), 0);
            const theme = THEMES[p.slug] || THEMES['super-party'];
            const minKids = p.min_kids || 7;
            const maxKids = p.max_kids || 50;

            const imgPath = p.image_url || `/images/catalogs/graduation/${p.slug}-banner.png`;
            const compactClass = items.length > 8 ? ' is-dense' : '';

            // Service names list
            const servicesListHtml = items.map(i =>
                `<li>${_escH(i.service_name).toUpperCase()}${i.duration_min ? `<span>${Number(i.duration_min)} хв</span>` : ''}</li>`
            ).join('');

            // Service descriptions
            const descsHtml = items
                .filter(i => i.service_description || i.catalog_description)
                .map(i => `<div class="desc-item"><strong>${_escH(i.service_name).toUpperCase()}</strong> — ${_escH(i.catalog_description || i.service_description)}</div>`)
                .join('');

            return `
    <section class="page pkg-page${compactClass}" id="pkg-${_escH(p.slug)}" style="--bg1:${theme.bg1};--bg2:${theme.bg2};--bg3:${theme.bg3};--accent:${theme.accent};--accent-soft:${theme.accentLight}">
        <div class="geo-overlay"></div>
        <div class="page-inner">
            <div class="hero-wrap">
                <img class="hero-img" src="${_escH(imgPath)}" alt="${_escH(p.name)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">
                <div class="hero-placeholder" style="background:${theme.heroGrad};display:none"><span class="hero-emoji">${theme.emoji}</span></div>
            </div>
            <div class="info-card">
                <div class="info-label">ВИПУСКНИЙ</div>
                <div class="info-title">${_escH(p.name).toUpperCase()}</div>
                <div class="info-row">
                    <div class="info-item"><span class="info-icon">⏱</span><span class="info-val">${fmtDurationHours(totalDuration)}</span><span class="info-unit">${durationUnit(totalDuration)}</span></div>
                    <div class="info-item"><span class="info-icon">👥</span><span class="info-val">${minKids}-${maxKids}</span><span class="info-unit">ДІТЕЙ</span></div>
                    <div class="info-item"><span class="info-icon">₴</span><span class="info-val">${Math.round(totalPrice)}</span><span class="info-unit">/ДИТИНА</span></div>
                </div>
                <div class="info-disclaimer">* В розважальному парку діти знаходяться увесь день. Це загальна тривалість заходів з нашими ведучими.</div>
            </div>
            <div class="svc-card" style="background:${theme.accentLight};border:2px solid ${theme.accent}40">
                <ul class="svc-list">${servicesListHtml}</ul>
            </div>
            ${descsHtml ? `<div class="desc-card">${descsHtml}</div>` : ''}
            <footer class="page-footer">
                <strong>${_escH(presentation.catalogFooterBrand)}</strong>
                ${presentation.catalogFooterContact ? `<span>${_escH(presentation.catalogFooterContact)}</span>` : ''}
            </footer>
        </div>
    </section>`;
        }).join('\n');
        const autoPrint = ['1', 'true', 'yes'].includes(String(req.query.print || '').toLowerCase());
        const pageCountText = packageSlug
            ? `${packageRows[0]?.name || 'Пакет'}`
            : `${packageRows.length} A4 сторінок`;

        const html = `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${_escH(presentation.catalogTitle)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800;900&display=swap" rel="stylesheet">
<style>
@page { margin: 0; size: A4 portrait; }
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { min-height: 100%; }
body { font-family: 'Nunito', sans-serif; margin: 0; padding: 0; color: #1a1a1a; background: #efe9df; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.print-toolbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 18px;
    background: rgba(17, 24, 39, 0.92);
    color: #fff;
    box-shadow: 0 10px 30px rgba(15, 23, 42, 0.22);
}
.print-toolbar strong { display: block; font-size: 16px; }
.print-toolbar span { display: block; color: rgba(255,255,255,0.72); font-size: 12px; margin-top: 2px; }
.print-toolbar button {
    border: 0;
    border-radius: 12px;
    background: #10b981;
    color: #fff;
    font: 900 14px 'Nunito', sans-serif;
    padding: 10px 18px;
    cursor: pointer;
}

.page {
    width: 210mm;
    height: 297mm;
    page-break-after: always;
    padding: 0;
    position: relative;
    overflow: hidden;
    margin: 18px auto;
    box-shadow: 0 18px 50px rgba(15, 23, 42, 0.24);
    background: #fff;
}
.page:last-child { page-break-after: avoid; }

/* Cover */
.cover-page {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: linear-gradient(135deg, #0D0D0D, #1a1a2e);
    color: white;
    text-align: center;
}
.cover-icon { font-size: 80px; margin-bottom: 24px; }
.cover-title { font-size: 48px; font-weight: 900; color: #C9A84C; line-height: 1.2; }
.cover-subtitle { font-size: 22px; color: rgba(255,255,255,0.7); margin-top: 12px; font-weight: 600; }
.cover-divider { width: 80px; height: 3px; background: #C9A84C; margin: 32px auto; border-radius: 2px; }
.cover-info { font-size: 18px; color: rgba(255,255,255,0.5); margin-top: 8px; }
.cover-contact { font-size: 15px; color: rgba(255,255,255,0.4); margin-top: 40px; line-height: 1.8; }

/* Package page — geometric mosaic */
.pkg-page {
    background: linear-gradient(135deg, var(--bg1), var(--bg2), var(--bg3));
    position: relative;
}
.geo-overlay {
    position: absolute; inset: 0; pointer-events: none;
    background-image:
        linear-gradient(30deg, rgba(255,255,255,0.14) 12%, transparent 12.5%, transparent 87%, rgba(255,255,255,0.14) 87.5%),
        linear-gradient(150deg, rgba(255,255,255,0.14) 12%, transparent 12.5%, transparent 87%, rgba(255,255,255,0.14) 87.5%),
        linear-gradient(30deg, rgba(255,255,255,0.09) 12%, transparent 12.5%, transparent 87%, rgba(255,255,255,0.09) 87.5%),
        linear-gradient(150deg, rgba(255,255,255,0.09) 12%, transparent 12.5%, transparent 87%, rgba(255,255,255,0.09) 87.5%),
        linear-gradient(60deg, rgba(255,255,255,0.07) 25%, transparent 25.5%, transparent 75%, rgba(255,255,255,0.07) 75%),
        linear-gradient(60deg, rgba(255,255,255,0.07) 25%, transparent 25.5%, transparent 75%, rgba(255,255,255,0.07) 75%);
    background-size: 40px 70px;
    background-position: 0 0, 0 0, 20px 35px, 20px 35px, 0 0, 20px 35px;
}
.page-inner {
    position: relative;
    z-index: 1;
    height: 100%;
    padding: 10mm;
    display: grid;
    grid-template-rows: 82mm auto auto minmax(0, 1fr) auto;
    gap: 4mm;
}

/* Hero */
.hero-wrap { width: 100%; height: 82mm; border-radius: 8mm; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.15); background: rgba(255,255,255,0.22); }
.hero-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.hero-placeholder { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
.hero-emoji { font-size: 60px; filter: drop-shadow(0 4px 8px rgba(0,0,0,0.3)); }

/* Info Card */
.info-card { background: rgba(255,255,255,0.93); border-radius: 6mm; padding: 4mm 5mm; text-align: center; border: 1.2mm solid rgba(255,255,255,0.72); }
.info-label { font-size: 10px; font-weight: 800; letter-spacing: 4px; color: #888; margin-bottom: 2px; }
.info-title { font-size: 23px; font-weight: 900; color: #1a1a1a; line-height: 1.06; margin-bottom: 3mm; text-transform: uppercase; }
.info-row { display: flex; justify-content: center; gap: 10mm; margin-bottom: 2mm; }
.info-item { display: flex; flex-direction: column; align-items: center; gap: 1px; }
.info-icon { font-size: 16px; }
.info-val { font-size: 20px; font-weight: 900; color: #1a1a1a; }
.info-unit { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 1px; color: #999; }
.info-disclaimer { font-size: 7px; color: #aaa; line-height: 1.3; margin-top: 4px; }

/* Services Card */
.svc-card { border-radius: 5mm; padding: 4mm 5mm; text-align: left; }
.svc-list { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2mm 5mm; }
.svc-list li { font-size: 9.5px; font-weight: 800; color: #1a1a1a; text-transform: uppercase; letter-spacing: 0.35px; display: flex; align-items: baseline; justify-content: space-between; gap: 3mm; border-bottom: 0.2mm solid rgba(0,0,0,0.08); padding-bottom: 1.3mm; }
.svc-list span { font-size: 8px; color: #64748b; white-space: nowrap; }

/* Description Card */
.desc-card { min-height: 0; overflow: hidden; background: rgba(255,255,255,0.88); border-radius: 5mm; padding: 3.5mm 4.5mm; border: 0.8mm solid rgba(255,255,255,0.5); display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 2mm 4mm; align-content: start; }
.desc-item { font-size: 7.4px; line-height: 1.27; color: #444; text-align: left; }
.desc-item:last-child { margin-bottom: 0; }
.desc-item strong { font-weight: 900; color: #1a1a1a; font-size: 7.8px; }
.page-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6mm;
    padding: 3mm 4mm;
    border-radius: 4mm;
    background: rgba(255,255,255,0.82);
    color: #1f2937;
    font-size: 9px;
}
.page-footer strong { color: var(--accent); font-size: 10px; }
.page-footer span { text-align: right; color: #475569; }
.pkg-page.is-dense .page-inner { grid-template-rows: 74mm auto auto minmax(0, 1fr) auto; gap: 3mm; padding: 8mm; }
.pkg-page.is-dense .hero-wrap { height: 74mm; }
.pkg-page.is-dense .info-card { padding: 3mm 4mm; }
.pkg-page.is-dense .svc-list li { font-size: 8.7px; }
.pkg-page.is-dense .desc-item { font-size: 6.8px; line-height: 1.22; }

@media screen {
    body { padding-bottom: 32px; }
    .page { border-radius: 8mm; }
    .page-anchor-note { display: none; }
}
@media print {
    .print-toolbar { display: none !important; }
    body { background: #fff !important; }
    .page {
        width: 210mm !important;
        height: 297mm !important;
        margin: 0 !important;
        box-shadow: none !important;
        border-radius: 0 !important;
        break-after: page;
        page-break-after: always;
    }
    .page:last-child { break-after: auto; page-break-after: auto; }
    .page, .page * {
        -webkit-print-color-adjust: exact !important;
        print-color-adjust: exact !important;
    }
}
</style>
</head>
<body>
    <div class="print-toolbar">
        <div>
            <strong>Випускні 2026 — A4 export</strong>
            <span>${_escH(pageCountText)} · один пакет = одна A4-сторінка</span>
        </div>
        <button type="button" onclick="window.print()">Друк / PDF</button>
    </div>
    ${packageSlug ? '' : `
    <div class="page cover-page">
        <div class="cover-icon">🎓</div>
        <div class="cover-title">Випускні 2026</div>
        <div class="cover-subtitle">${_escH(presentation.coverSubtitle)}</div>
        <div class="cover-divider"></div>
        <div class="cover-info">${packageRows.length} пакетних пропозицій для вашого класу</div>
        <div class="cover-contact">
            ${presentation.coverContactLines.map(line => _escH(line)).join('<br>\n            ')}
        </div>
    </div>`}
${packagePages}
${autoPrint ? `<script>
window.addEventListener('load', function() {
    var images = Array.from(document.images || []);
    Promise.all(images.map(function(img) {
        if (img.complete) return Promise.resolve();
        return new Promise(function(resolve) {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
            setTimeout(resolve, 1600);
        });
    })).then(function() {
        setTimeout(function() { window.print(); }, 300);
    });
});
</script>` : ''}
</body>
</html>`;

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    } catch (err) {
        log.error('Catalog export error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.__test = {
    quoteInputIssue,
    GRADUATION_BOOKING_CONTEXT_UNSUPPORTED,
    GRADUATION_BUSINESS_CONTEXT_UNAVAILABLE,
    GRADUATION_SINGLE_BUSINESS_REQUIRED,
    graduationBookingConversionStatus,
    graduationBusinessPresentation,
    requireGraduationBusinessContext
};

module.exports = router;
