/**
 * routes/settings.js — Settings, stats, rooms, health
 */
const router = require('express').Router();
const { pool } = require('../db');
const { validateDate, validateTime, validateSettingKey, mapBookingRow, timeToMinutes } = require('../services/booking');
const { createLogger } = require('../utils/logger');
const { logAdminAction } = require('../services/adminAudit');
const { settingsCache } = require('../services/cache');
const {
    SCHEDULE_DAY_LOCK_SETTINGS_KEY, loadScheduleDayLockSettings, saveScheduleDayLockSettings
} = require('../services/scheduleDayLock');
const {
    COMPANY_WORKING_HOURS_KEY, loadCompanyWorkingHours, normalizeCompanyWorkingHours, saveCompanyWorkingHours
} = require('../services/companyWorkingHours');
const {
    MAX_STEP_MINUTES, MENTION_LADDER_SETTING_KEY, loadMentionLadder, normalizeMentionLadder, saveMentionLadder
} = require('../services/chatMentionLadder');
const {
    SCHEDULE_UNLOCK_APPROVERS_KEY, ScheduleUnlockError, loadScheduleUnlockApproverSettings,
    loadScheduleUnlockApproverCandidates, saveScheduleUnlockApproverSettings
} = require('../services/scheduleUnlockRequests');
const { normalizeBookingTaskRule, BOOKING_DAY_OPERATION } = require('../services/bookingTaskRuleDecision');
const { listBookingDayTaskRuns } = require('../services/bookingDayTaskRuns');
const { checkLegacyRuleScope, legacyConfigBusinessSql } = require('../services/legacyBookingRuleScope');
const { getAssignableTaskOwners } = require('../services/taskExecution');
const {
    readBookingTaskRules, saveBookingTaskRule, conflictingBookingTaskRule, conflictingLegacyTableRule, withLegacyBookingRuleWrite
} = require('../services/bookingTaskRuleStore');
const { loadCanonicalRuleBooking, evaluateRuleBooking, searchRuleBookings } = require('../services/bookingTaskRulePreview');
const { describeBookingRulePlan } = require('../services/bookingTaskOccurrence');
const { reviewBookingActionLink } = require('../services/bookingTaskTransition');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { getReleaseMetadata } = require('../services/release');
const { createWriteRateLimiter } = require('../middleware/rateLimit');
const {
    ParkDarProductionAttestationError,
    PRODUCTION_ATTESTATION_MARKER_PARAM,
    buildProductionAttestation
} = require('../services/payments/parkDarProductionAttestation');
const {
    DEFAULT_TIMELINE_CONTEXT,
    timelineContextFromRequest,
    requireTimelineContext,
    requireTimelineAction
} = require('../services/timelineContext');
const {
    businessContextFromRequest,
    requireBusinessContext,
    resolveBusinessScope,
    requireBusinessScope,
    pushBusinessScopeCondition,
    requireWritableBusinessScope
} = require('../services/businessContext');
const {
    getTimelineDisplaySettings,
    normalizeTimelineDisplaySettings,
    resourceTypeForDisplayMode,
    timelineResourceAvailability
} = require('../services/timelineResources');
const {
    mergeTimelineVisibilityPayload,
    normalizeTimelineVisibilityView,
    timelineVisibilityResponse
} = require('../services/timelineVisibilitySettings');
const { buildBusinessOperatingProfile } = require('../services/businessProfile');
const {
    businessCabinetCatalog,
    businessCabinetForUser,
    businessCabinetSettingsKey,
    getBusinessCabinetSettings,
    isTimelineContext,
    saveBusinessCabinetSettings
} = require('../services/businessCabinet');
const { buildBusinessLiveCounters } = require('../services/businessLiveCounters');
const {
    getChatSettingsBundle,
    getAIProviderDiagnostics,
    getUnifiedAIConfig,
    publicAIConfig,
    testUnifiedAIConfig,
    saveChatAISettings,
    getStoredIntegrationsSettings,
    saveIntegrationsSettings,
    getStoredGuardianSettings,
    saveGuardianSettings
} = require('../services/ai-config');

const { requireAction, authenticateToken } = require('../middleware/auth');
const { requireParkRecords } = require('../middleware/businessScopeGuard');
const { AGENCY_SECTIONS, PROFILE_KEY, agencySections, isAgency, saveAgencySections } = require('../services/operatingProfile');
const { PARK_GROUP_SETTINGS, ruleWritesToPark } = require('../services/outgoingCompany');
const { parseTelegramAddress, refuseCompanyGroup } = require('../services/telegramDirectory');
const { COMPANY_KEY, readCompanyCardForm, saveCompanyCard } = require('../services/companyCard');
const { isSafeSettingReadKey } = require('../services/settingsAccessPolicy');
const log = createLogger('Settings');
const parkDarProductionAttestationLimiter = createWriteRateLimiter('park-dar-production-attestation', {
    windowMs: 60_000,
    max: 10,
    methods: ['GET']
});

function limitParkDarProductionAttestation(req, res, next) {
    if (req.query?.[PRODUCTION_ATTESTATION_MARKER_PARAM] === undefined) return next();
    return parkDarProductionAttestationLimiter(req, res, next);
}

function activeBookingStatusSql(alias = '') {
    const column = alias ? `${alias}.status` : 'status';
    return `LOWER(COALESCE(NULLIF(BTRIM(${column}), ''), 'confirmed')) != 'cancelled'`;
}

function roomAvailabilityPayloadFromResources(payload = {}) {
    const resources = Array.isArray(payload.resources) ? payload.resources : [];
    const rooms = resources.map(resource => ({
        name: resource.name,
        room: resource.name,
        resourceId: resource.resourceId,
        shortName: resource.shortName || null,
        color: resource.color || null,
        occupied: Boolean(resource.occupied),
        free: !resource.occupied && resource.capacityAvailable !== false,
        capacityAvailable: resource.capacityAvailable !== false,
        unavailableReason: resource.unavailableReason || null,
        bookings: Array.isArray(resource.bookings) ? resource.bookings : [],
        dayBookings: Array.isArray(resource.dayBookings) ? resource.dayBookings : []
    }));
    const dayBookingsByRoom = {};
    rooms.forEach(room => {
        dayBookingsByRoom[room.name] = room.dayBookings;
    });
    return {
        ...payload,
        rooms,
        dayBookingsByRoom
    };
}

const REQUIRED_SCHEMA_MIGRATIONS = Object.freeze([
    '216_booking_banquet_links',
    '260_leads_kanban_position',
    '262_leads_customer_links_and_value'
]);

const TRACKED_DATA_MIGRATIONS = Object.freeze([
    '261_leads_customer_card_canonical_customers'
]);

const REQUIRED_SCHEMA_COLUMNS = Object.freeze([
    ['bookings', 'business_context'],
    ['bookings', 'customer_id'],
    ['booking_banquet_links', 'relation_type'],
    ['customers', 'business_context'],
    ['customer_cards', 'business_context'],
    ['leads', 'business_context'],
    ['leads', 'kanban_position'],
    ['leads', 'potential_value'],
    ['lead_customer_links', 'business_context'],
    ['lead_customer_links', 'lead_id'],
    ['lead_customer_links', 'customer_id'],
    ['lead_customer_links', 'link_type']
]);

async function getRuntimeSchemaDiagnostics() {
    const diagnostics = {
        status: 'ok',
        migrations: {},
        dataMigrations: {},
        columns: {},
        missing: [],
        warnings: [],
        pendingDataMigrations: []
    };
    try {
        const migrationResult = await pool.query(
            'SELECT version FROM schema_migrations WHERE version = ANY($1::text[])',
            [REQUIRED_SCHEMA_MIGRATIONS]
        );
        const applied = new Set(migrationResult.rows.map(row => String(row.version || '')));
        for (const version of REQUIRED_SCHEMA_MIGRATIONS) {
            const ok = applied.has(version);
            diagnostics.migrations[version] = ok;
            if (!ok) diagnostics.missing.push(`migration:${version}`);
        }

        const dataMigrationResult = await pool.query(
            'SELECT version FROM schema_migrations WHERE version = ANY($1::text[])',
            [TRACKED_DATA_MIGRATIONS]
        );
        const appliedDataMigrations = new Set(dataMigrationResult.rows.map(row => String(row.version || '')));
        for (const version of TRACKED_DATA_MIGRATIONS) {
            const ok = appliedDataMigrations.has(version);
            diagnostics.dataMigrations[version] = ok;
            if (!ok) {
                diagnostics.pendingDataMigrations.push(version);
                diagnostics.warnings.push(`pending-data-migration:${version}`);
            }
        }

        const columnResult = await pool.query(
            `SELECT table_name, column_name
               FROM information_schema.columns
              WHERE table_schema = 'public'
                AND (table_name, column_name) IN (
                    ${REQUIRED_SCHEMA_COLUMNS.map((_, index) => `($${index * 2 + 1}, $${index * 2 + 2})`).join(', ')}
                )`,
            REQUIRED_SCHEMA_COLUMNS.flat()
        );
        const existingColumns = new Set(columnResult.rows.map(row => `${row.table_name}.${row.column_name}`));
        for (const [table, column] of REQUIRED_SCHEMA_COLUMNS) {
            const key = `${table}.${column}`;
            const ok = existingColumns.has(key);
            diagnostics.columns[key] = ok;
            if (!ok) diagnostics.missing.push(`column:${key}`);
        }

        diagnostics.status = diagnostics.missing.length ? 'degraded' : 'ok';
    } catch (err) {
        diagnostics.status = 'error';
        diagnostics.error = err.message;
    }
    return diagnostics;
}

async function buildBaseHealth() {
    const release = getReleaseMetadata();
    const checks = {
        version: release.version,
        releaseLabel: release.releaseLabel,
        database: 'unknown',
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
    };
    const mem = process.memoryUsage();
    checks.memory = {
        rss: Math.round(mem.rss / 1024 / 1024) + 'MB',
        heap: Math.round(mem.heapUsed / 1024 / 1024) + '/' + Math.round(mem.heapTotal / 1024 / 1024) + 'MB'
    };
    try {
        const start = Date.now();
        await pool.query('SELECT 1');
        checks.database = 'connected';
        checks.dbLatency = (Date.now() - start) + 'ms';
        checks.pool = { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
    } catch (err) {
        checks.database = 'error: ' + err.message;
    }
    checks.status = checks.database === 'connected' ? 'ok' : 'degraded';
    return checks;
}

async function buildDeepHealth() {
    const checks = await buildBaseHealth();
    checks.schema = checks.database === 'connected'
        ? await getRuntimeSchemaDiagnostics()
        : { status: 'unknown', missing: [] };
    try {
        const uc = await pool.query('SELECT COUNT(*)::int as c FROM users');
        checks.userCount = uc.rows[0].c;
    } catch {}
    checks.status = checks.database === 'connected' && checks.schema.status === 'ok' ? 'ok' : 'degraded';
    return checks;
}

// v39.8: Move version + health BEFORE auth (must be public)
// Duplicates removed from below auth wall

router.get('/version', limitParkDarProductionAttestation, async (req, res) => {
    const attestationKeys = ['blockId', 'manifestSha256', 'nonce'];
    const requestedAttestation = req.query?.[PRODUCTION_ATTESTATION_MARKER_PARAM];
    if (requestedAttestation === undefined) return res.json(getReleaseMetadata());
    res.set('Cache-Control', 'no-store, max-age=0');
    if (requestedAttestation !== '1') {
        return res.status(400).json({ success: false, code: 'park_dar_attestation_marker_invalid' });
    }
    try {
        const attestation = await buildProductionAttestation({
            challenge: Object.fromEntries(attestationKeys.map(key => [key, req.query?.[key]])),
            dbPool: pool
        });
        return res.status(200).json(attestation);
    } catch (error) {
        if (error instanceof ParkDarProductionAttestationError) {
            return res.status(error.status || 503).json({ success: false, code: error.code });
        }
        log.error('PARK/DAR production attestation failed', { code: 'park_dar_attestation_internal_error' });
        return res.status(503).json({ success: false, code: 'park_dar_attestation_unavailable' });
    }
});

router.get('/health', async (req, res) => {
    res.json(await buildBaseHealth());
});

router.get('/ready', async (req, res) => {
    const checks = await buildDeepHealth();
    res.status(checks.status === 'ok' ? 200 : 503).json(checks);
});

router.get('/health/deep', async (req, res) => {
    res.json(await buildDeepHealth());
});

// v39.8: Security — require authentication for remaining endpoints
router.use(authenticateToken);
const mobileNavigation = require('../services/mobileNavigation');
const {
    MODES: ADDED_CHILDREN_PRICES,
    loadAddedChildrenPrice,
    saveAddedChildrenPrice,
    settingsKey: addedChildrenPriceKey
} = require('../services/addedChildrenPrice');
const { KEY: PRODUCT_ROADMAP_KEY } = require('../services/productRoadmap');
mobileNavigation.register(router, pool, logAdminAction);

const requireSettingsManagement = requireAction('manage_settings');
const COPY_KEYS = Object.freeze(['installation_profile', PROFILE_KEY, 'travel_zones']);
// Settings without a business in their key are the ones of Park. The timeline, the cabinet
// and the booking task rules keep their own settings per business below.
const requireParkSettings = requireParkRecords();
router.use(['/settings/chat', '/settings/ai', '/settings/chat-mention-ladder', '/settings/company-working-hours', '/settings/company-card',
    '/settings/schedule-unlock-approvers', '/system-status'], requireParkSettings);
router.use(['/settings/schedule-day-lock', '/settings/language'], requireParkRecords({ sharedRead: true }));
function requireSettingReadAccess(req, res, next) {
    if (isSafeSettingReadKey(req.params?.key)) return next();
    return requireSettingsManagement(req, res, () => requireParkSettings(req, res, next));
}

function auditChatSettings(req, target, details) {
    logAdminAction('chat_settings_update', 'settings', {
        username: req.user?.username,
        target,
        details,
        ip: req.ip,
        requestId: req.headers['x-request-id']
    });
}

// v0.55.1: Dedicated chat/AI/integration/guardian settings surface.
router.get('/settings/chat', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        res.json(await getChatSettingsBundle());
    } catch (err) {
        log.error('GET /settings/chat error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/settings/ai/providers', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        res.json(await getAIProviderDiagnostics());
    } catch (err) {
        log.error('GET /settings/ai/providers error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/chat', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const body = req.body || {};
        if (body.chatAi) await saveChatAISettings(body.chatAi);
        if (body.integrations) await saveIntegrationsSettings(body.integrations);
        if (body.guardian) await saveGuardianSettings(body.guardian);
        auditChatSettings(req, 'chat_bundle', {
            updated: Object.keys(body).filter(key => ['chatAi', 'integrations', 'guardian'].includes(key))
        });
        res.json(await getChatSettingsBundle());
    } catch (err) {
        log.error('PUT /settings/chat error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/settings/chat/ai', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        res.json(publicAIConfig(await getUnifiedAIConfig({ scope: 'chat_ai' })));
    } catch (err) {
        log.error('GET /settings/chat/ai error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/chat/ai', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        await saveChatAISettings(req.body || {});
        auditChatSettings(req, 'chat_ai', {
            provider: req.body?.provider,
            model: req.body?.model,
            enabled: req.body?.enabled !== false,
            keySource: 'crm_ai_default'
        });
        res.json(publicAIConfig(await getUnifiedAIConfig({ scope: 'chat_ai' })));
    } catch (err) {
        log.error('PUT /settings/chat/ai error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/settings/chat/ai/test', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const result = await testUnifiedAIConfig({
            scope: 'chat_ai',
            live: req.body?.live !== false
        });
        res.status(result.ok ? 200 : 503).json(result);
    } catch (err) {
        log.error('POST /settings/chat/ai/test error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/settings/chat/integrations', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        res.json(await getStoredIntegrationsSettings());
    } catch (err) {
        log.error('GET /settings/chat/integrations error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/chat/integrations', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const settings = await saveIntegrationsSettings(req.body || {});
        auditChatSettings(req, 'chat_integrations', settings);
        res.json(settings);
    } catch (err) {
        log.error('PUT /settings/chat/integrations error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/settings/chat/guardian', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const [settings, ai] = await Promise.all([
            getStoredGuardianSettings(),
            getUnifiedAIConfig({ scope: 'guardian_ai' })
        ]);
        res.json({ ...settings, ai: publicAIConfig(ai) });
    } catch (err) {
        log.error('GET /settings/chat/guardian error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/chat/guardian', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const settings = await saveGuardianSettings(req.body || {});
        auditChatSettings(req, 'guardian_ai', {
            enabled: settings.enabled,
            digestEnabled: settings.digestEnabled,
            securityLogEnabled: settings.securityLogEnabled,
            analyticsEnabled: settings.analyticsEnabled,
            provider: settings.provider,
            model: settings.model,
            keySource: settings.keySource
        });
        const ai = await getUnifiedAIConfig({ scope: 'guardian_ai' });
        res.json({ ...settings, ai: publicAIConfig(ai) });
    } catch (err) {
        log.error('PUT /settings/chat/guardian error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/stats/:dateFrom/:dateTo', requireAction('settings.advanced.manage'), requireAction('view_revenue'), async (req, res) => {
    try {
        const { dateFrom, dateTo } = req.params;
        if (!validateDate(dateFrom) || !validateDate(dateTo)) {
            return res.status(400).json({ error: 'Invalid date format' });
        }
        const scope = resolveBusinessScope(req);
        if (!requireBusinessScope(req, res, scope)) return;
        const params = [dateFrom, dateTo];
        const business = pushBusinessScopeCondition(params, scope, 'b');
        const visibility = getVisibleBookingScope(req.user, params, 'b');
        const result = await pool.query(
            `SELECT b.* FROM bookings b
             WHERE b.date >= $1 AND b.date <= $2
               AND ${business}
               AND b.linked_to IS NULL
               AND ${activeBookingStatusSql('b')}
               ${visibility.sql}
             ORDER BY b.date, b.time`,
            params
        );
        res.json(result.rows.map(mapBookingRow));
    } catch (err) {
        log.error('Stats error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Settings CRUD — v19.10: with in-memory cache
function timelineVisibilitySettingsKey(context) {
    return `timeline_visibility:${context || DEFAULT_TIMELINE_CONTEXT}`;
}

function timelineDisplaySettingsKey(context) {
    return `timeline_display:${context || DEFAULT_TIMELINE_CONTEXT}`;
}

function sanitizeTimelineDisplayPayload(body, context) {
    return normalizeTimelineDisplaySettings(body || {}, context);
}

function timelineVisibilityViewFromRequest(req) {
    return normalizeTimelineVisibilityView(
        req?.body?.timelineView
        || req?.body?.timeline_view
        || req?.body?.view
        || req?.query?.timelineView
        || req?.query?.timeline_view
        || req?.query?.view,
        null
    );
}

router.get('/settings/timeline-visibility', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        const view = timelineVisibilityViewFromRequest(req);
        if (!requireTimelineContext(req, res, context)) return;
        const key = timelineVisibilitySettingsKey(context);
        const cached = settingsCache.get(key);
        const raw = cached !== null
            ? cached
            : (await pool.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0]?.value;
        if (cached === null) settingsCache.set(key, raw || null);

        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
        res.json(timelineVisibilityResponse(parsed || {}, context, { view }));
    } catch (err) {
        log.error('GET /settings/timeline-visibility error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/timeline-visibility', requireSettingsManagement, async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        const view = timelineVisibilityViewFromRequest(req);
        if (!requireTimelineAction(req, res, context, 'settings')) return;
        const key = timelineVisibilitySettingsKey(context);
        const cached = settingsCache.get(key);
        const raw = cached !== null
            ? cached
            : (await pool.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0]?.value;
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
        const payload = mergeTimelineVisibilityPayload(parsed || {}, req.body || {}, context, {
            view,
            updatedAt: new Date().toISOString(),
            updatedBy: req.user?.username || req.user?.id || null
        });
        const value = JSON.stringify(payload);
        await pool.query(
            `INSERT INTO settings (key, value)
             VALUES ($1, $2)
             ON CONFLICT (key) DO UPDATE SET value = $2`,
            [key, value]
        );
        settingsCache.invalidate(key);
        logAdminAction('timeline_visibility_update', 'settings', {
            username: req.user?.username,
            target: key,
            details: {
                context,
                view: view || 'animators',
                timelineId: payload.timelineId,
                blocks: Object.keys(payload.blocks || {}),
                legacyOverrideKeys: Object.keys(payload.overrides || {})
            },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(timelineVisibilityResponse(payload, context, { view }));
    } catch (err) {
        log.error('PUT /settings/timeline-visibility error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/settings/timeline-display', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, context)) return;
        const key = timelineDisplaySettingsKey(context);
        const cached = settingsCache.get(key);
        const raw = cached !== null
            ? cached
            : (await pool.query('SELECT value FROM settings WHERE key = $1', [key])).rows[0]?.value;
        if (cached === null) settingsCache.set(key, raw || null);

        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
        res.json({
            context,
            ...sanitizeTimelineDisplayPayload(parsed || {}, context),
            updatedAt: parsed?.updatedAt || null,
            updatedBy: parsed?.updatedBy || null
        });
    } catch (err) {
        log.error('GET /settings/timeline-display error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/timeline-display', requireSettingsManagement, async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineAction(req, res, context, 'settings')) return;
        const key = timelineDisplaySettingsKey(context);
        const payload = {
            ...sanitizeTimelineDisplayPayload(req.body || {}, context),
            context,
            updatedAt: new Date().toISOString(),
            updatedBy: req.user?.username || req.user?.id || null
        };
        const value = JSON.stringify(payload);
        await pool.query(
            `INSERT INTO settings (key, value)
             VALUES ($1, $2)
             ON CONFLICT (key) DO UPDATE SET value = $2`,
            [key, value]
        );
        settingsCache.invalidate(key);
        logAdminAction('timeline_display_update', 'settings', {
            username: req.user?.username,
            target: key,
            details: {
                context,
                mode: payload.mode,
                timelineEnabled: payload.timelineEnabled,
                startPage: payload.startPage,
                resourceModel: payload.resourceModel,
                enabledModules: Object.keys(payload.enabledModules || {}).filter(key => payload.enabledModules[key]),
                timelineFeatures: Object.keys(payload.timelineFeatures || {}).filter(key => payload.timelineFeatures[key]),
                parkKitchenMode: payload.parkKitchenMode
            },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(payload);
    } catch (err) {
        log.error('PUT /settings/timeline-display error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// «Діти, яких додали пізніше»: the agreed or the current price of a programme, per business.
// The booking form reads it to show the same sum as the save.
router.get('/settings/added-children-price', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, context) || !requireTimelineAction(req, res, context, 'view')) return;
        res.json({ mode: await loadAddedChildrenPrice(pool, context) });
    } catch (err) {
        log.error('GET /settings/added-children-price error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/added-children-price', requireSettingsManagement, async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineAction(req, res, context, 'settings')) return;
        if (!ADDED_CHILDREN_PRICES.includes(req.body?.mode)) {
            return res.status(400).json({ error: 'Оберіть стару або нову ціну для доданих дітей.' });
        }
        const before = await loadAddedChildrenPrice(pool, context);
        const mode = await saveAddedChildrenPrice(pool, context, req.body.mode);
        logAdminAction('added_children_price_update', 'settings', {
            username: req.user?.username,
            target: addedChildrenPriceKey(context),
            details: { mode, previousMode: before },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json({ mode });
    } catch (err) {
        log.error('PUT /settings/added-children-price error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// «Закривати минулі дні»: the switch for the shared past-day schedule guard (Г21).
router.get('/settings/schedule-day-lock', async (req, res) => {
    try {
        res.json(await loadScheduleDayLockSettings(pool));
    } catch (err) {
        log.error('GET /settings/schedule-day-lock error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/schedule-day-lock', requireSettingsManagement, async (req, res) => {
    try {
        if (typeof req.body?.enabled !== 'boolean') {
            return res.status(400).json({ error: 'Вкажіть, чи закривати минулі дні.' });
        }
        const before = await loadScheduleDayLockSettings(pool);
        const payload = await saveScheduleDayLockSettings(pool, { enabled: req.body.enabled }, req.user?.username || req.user?.id || null);
        logAdminAction('schedule_day_lock_update', 'settings', {
            username: req.user?.username,
            target: SCHEDULE_DAY_LOCK_SETTINGS_KEY,
            details: { enabled: payload.enabled, previousEnabled: before.enabled },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(payload);
    } catch (err) {
        log.error('PUT /settings/schedule-day-lock error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Mention ladder: minutes before an unread @mention is pushed again, then written to Telegram.
router.get('/settings/chat-mention-ladder', requireSettingsManagement, async (req, res) => {
    try {
        res.json(await loadMentionLadder(pool));
    } catch (err) {
        log.error('GET /settings/chat-mention-ladder error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/chat-mention-ladder', requireSettingsManagement, async (req, res) => {
    try {
        if (!normalizeMentionLadder(req.body)) {
            return res.status(400).json({ error: `Вкажіть цілі хвилини від 0 до ${MAX_STEP_MINUTES}.` });
        }
        const before = await loadMentionLadder(pool);
        const payload = await saveMentionLadder(pool, req.body);
        logAdminAction('chat_mention_ladder_update', 'settings', {
            username: req.user?.username,
            target: MENTION_LADDER_SETTING_KEY,
            details: { ...payload, previous: before },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(payload);
    } catch (err) {
        log.error('PUT /settings/chat-mention-ladder error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// «Робочий час компанії»: chat reminders take the start of the working day from it.
router.get('/settings/company-working-hours', requireSettingsManagement, async (req, res) => {
    try {
        res.json(await loadCompanyWorkingHours(pool));
    } catch (err) {
        log.error('GET /settings/company-working-hours error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/company-working-hours', requireSettingsManagement, async (req, res) => {
    try {
        if (!normalizeCompanyWorkingHours(req.body)) {
            return res.status(400).json({ error: 'Вкажіть початок і кінець роботи; кінець має бути пізніше за початок.' });
        }
        const before = await loadCompanyWorkingHours(pool);
        const payload = await saveCompanyWorkingHours(pool, req.body);
        logAdminAction('company_working_hours_update', 'settings', {
            username: req.user?.username,
            target: COMPANY_WORKING_HOURS_KEY,
            details: { ...payload, previous: before },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(payload);
    } catch (err) {
        log.error('PUT /settings/company-working-hours error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// «Меню агенції»: sections of a venue that an agency keeps hidden until they are brought back.
router.get('/settings/agency-sections', requireSettingsManagement, (req, res) => {
    if (!isAgency()) return res.status(404).json({ error: 'Режим виїзної агенції не увімкнено.' });
    res.json({ available: AGENCY_SECTIONS, shown: agencySections() });
});

router.put('/settings/agency-sections', requireSettingsManagement, async (req, res) => {
    try {
        if (!isAgency()) return res.status(404).json({ error: 'Режим виїзної агенції не увімкнено.' });
        const { shown } = req.body || {};
        if (!Array.isArray(shown) || shown.some(key => !Object.hasOwn(AGENCY_SECTIONS, key))) {
            return res.status(400).json({ error: 'Невідомий розділ меню.' });
        }
        const before = agencySections();
        const saved = await saveAgencySections(pool, shown);
        logAdminAction('agency_sections_update', 'settings', {
            username: req.user?.username, target: PROFILE_KEY, details: { shown: saved, previous: before },
            ip: req.ip, requestId: req.headers['x-request-id']
        });
        res.json({ available: AGENCY_SECTIONS, shown: saved });
    } catch (err) {
        log.error('PUT /settings/agency-sections error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// «Компанія»: what the whole CRM shows and prints about the company (docs/specs/company-card.md).
router.get('/settings/company-card', requireSettingsManagement, async (req, res) => {
    try {
        res.json(await readCompanyCardForm(pool));
    } catch (err) {
        log.error('GET /settings/company-card error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/company-card', requireSettingsManagement, async (req, res) => {
    try {
        const { logoData: _before, ...previous } = await readCompanyCardForm(pool);
        const saved = await saveCompanyCard(pool, req.body);
        const { logoData: _after, ...details } = saved;
        logAdminAction('company_card_update', 'settings', {
            username: req.user?.username,
            target: COMPANY_KEY,
            details: { ...details, logoReplaced: Boolean(req.body?.logo), previous },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(saved);
    } catch (err) {
        if (err.statusCode === 400) return res.status(400).json({ error: err.message });
        log.error('PUT /settings/company-card error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// «Відкрити період»: who is asked to reopen past days. Only holders of hr.schedule.supervise can
// be chosen; an empty list asks all of them (Г21).
router.get('/settings/schedule-unlock-approvers', requireSettingsManagement, async (req, res) => {
    try {
        const [settings, candidates] = await Promise.all([
            loadScheduleUnlockApproverSettings(pool),
            loadScheduleUnlockApproverCandidates(pool, businessContextFromRequest(req))
        ]);
        res.json({ ...settings, candidates });
    } catch (err) {
        log.error('GET /settings/schedule-unlock-approvers error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/settings/schedule-unlock-approvers', requireSettingsManagement, async (req, res) => {
    try {
        if (!Array.isArray(req.body?.userIds)) {
            return res.status(400).json({ error: 'Вкажіть список погоджувачів.' });
        }
        const before = await loadScheduleUnlockApproverSettings(pool);
        const payload = await saveScheduleUnlockApproverSettings(pool, req.body.userIds, req.user?.username || req.user?.id || null, businessContextFromRequest(req));
        logAdminAction('schedule_unlock_approvers_update', 'settings', {
            username: req.user?.username,
            target: SCHEDULE_UNLOCK_APPROVERS_KEY,
            details: { userIds: payload.userIds, previousUserIds: before.userIds },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json(payload);
    } catch (err) {
        if (err instanceof ScheduleUnlockError) {
            return res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
        }
        log.error('PUT /settings/schedule-unlock-approvers error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/business/profile', async (req, res) => {
    try {
        const scope = resolveBusinessScope(req);
        if (!requireBusinessScope(req, res, scope)) return;
        const businessProfile = await buildBusinessOperatingProfile(pool, req.user, {
            scope,
            includeIntegrations: true
        });
        res.json({
            success: true,
            businessContext: businessProfile.activeBusinessContext,
            businessScope: businessProfile.scope,
            businessProfile
        });
    } catch (err) {
        log.error('GET /business/profile error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/business/live-counters', async (req, res) => {
    try {
        const scope = resolveBusinessScope(req);
        if (!requireBusinessScope(req, res, scope)) return;
        const payload = await buildBusinessLiveCounters(pool, req.user, scope);
        res.json(payload);
    } catch (err) {
        log.error('GET /business/live-counters error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.get('/business/cabinet', async (req, res) => {
    try {
        const context = businessContextFromRequest(req);
        if (!requireBusinessContext(req, res, context)) return;
        const cabinet = businessCabinetForUser(await getBusinessCabinetSettings(pool, context), req.user);
        res.json({
            success: true,
            businessContext: context,
            cabinet,
            catalog: businessCabinetCatalog()
        });
    } catch (err) {
        log.error('GET /business/cabinet error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

router.put('/business/cabinet', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const scope = resolveBusinessScope(req);
        if (!requireWritableBusinessScope(req, res, scope)) return;
        const context = businessContextFromRequest(req);
        if (!requireBusinessContext(req, res, context)) return;
        if (isTimelineContext(context) && !requireTimelineAction(req, res, context, 'settings')) return;
        const cabinet = await saveBusinessCabinetSettings(pool, context, req.body || {}, req.user);
        settingsCache.invalidate(businessCabinetSettingsKey(context));
        if (isTimelineContext(context)) settingsCache.invalidate(`timeline_display:${context}`);
        const businessProfile = await buildBusinessOperatingProfile(pool, req.user, {
            scope: { ...scope, activeContext: context, selectedContexts: [context] },
            includeIntegrations: true
        });
        logAdminAction('business_cabinet_update', 'settings', {
            username: req.user?.username,
            target: businessCabinetSettingsKey(context),
            details: {
                context,
                businessType: cabinet.businessType,
                timelineMode: cabinet.timelineMode,
                timelineEnabled: cabinet.timelineEnabled,
                startPage: cabinet.startPage,
                enabledModules: cabinet.modules?.enabledIds || [],
                disabledModules: cabinet.modules?.disabledIds || []
            },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json({
            success: true,
            businessContext: context,
            cabinet,
            businessProfile
        });
    } catch (err) {
        log.error('PUT /business/cabinet error', err);
        res.status(err.status || 500).json({ success: false, error: err.status ? err.message : 'Internal server error',
            ...(err.status && err.code ? { code: err.code } : {}) });
    }
});

router.get('/settings/:key', requireSettingReadAccess, async (req, res) => {
    try {
        const key = req.params.key;
        if (key === mobileNavigation.KEY || key === PRODUCT_ROADMAP_KEY) return res.sendStatus(403);
        const cached = settingsCache.get(key);
        if (cached !== null) {
            return res.json({ value: cached });
        }
        const result = await pool.query('SELECT value FROM settings WHERE key = $1', [key]);
        const value = result.rows.length > 0 ? result.rows[0].value : null;
        settingsCache.set(key, value);
        res.json({ value });
    } catch (err) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/settings', requireAction('settings.advanced.manage'), requireSettingsManagement, requireParkSettings, async (req, res) => {
    try {
        const { key, value } = req.body;
        if (!key || !validateSettingKey(key)) {
            return res.status(400).json({ error: 'Invalid setting key' });
        }
        if (typeof value !== 'string' || value.length > 1000) {
            return res.status(400).json({ error: 'Invalid setting value' });
        }
        // What this copy is and how its company works is set by its own commands and forms, never as a plain value.
        if (COPY_KEYS.includes(key)) return res.status(403).json({ error: 'Це налаштування змінюється не тут.' });
        if (PARK_GROUP_SETTINGS.includes(key)) await refuseCompanyGroup(pool, parseTelegramAddress(value)?.chatId || value.trim());
        await pool.query(
            `INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2`,
            [key, value]
        );
        settingsCache.invalidate(key);
        // v19.10: Audit trail for settings changes
        logAdminAction('settings_update', 'settings', {
            username: req.user?.username, target: key,
            details: { value: value.length > 50 ? value.slice(0, 50) + '...' : value },
            ip: req.ip, requestId: req.headers['x-request-id']
        });
        res.json({ success: true });
    } catch (err) {
        if (err.statusCode === 400) return res.status(400).json({ error: err.message });
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v33.3: PUT /api/settings/language — dedicated language endpoint
router.put('/settings/language', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const { value } = req.body;
        if (!['uk', 'en'].includes(value)) {
            return res.status(400).json({ error: 'value must be uk or en' });
        }
        await pool.query(
            `INSERT INTO settings (key, value) VALUES ('language', $1) ON CONFLICT (key) DO UPDATE SET value = $1`,
            [value]
        );
        settingsCache.invalidate('language');
        res.json({ success: true, value });
    } catch (err) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Free rooms
router.get('/rooms/free/:date/:time/:duration', async (req, res) => {
    try {
        const { date, time, duration } = req.params;
        if (!validateDate(date)) return res.status(400).json({ error: 'Invalid date' });
        if (!validateTime(time)) return res.status(400).json({ error: 'Invalid time' });
        const dur = parseInt(duration) || 60;
        const context = timelineContextFromRequest(req);
        if (!requireTimelineContext(req, res, context)) return;
        const display = await getTimelineDisplaySettings(pool, context);
        const resourceType = resourceTypeForDisplayMode(display.mode, display);
        if (resourceType || display.mode === 'park') {
            const resourceAvailability = await timelineResourceAvailability(pool, {
                actor: req.user,
                context,
                type: resourceType || 'room',
                date,
                time,
                duration: dur,
                capacity: req.query.capacity || req.query.attendees || req.query.kidsCount
            });
            return res.json((resourceType === 'room' || (!resourceType && display.mode === 'park'))
                ? roomAvailabilityPayloadFromResources(resourceAvailability)
                : resourceAvailability);
        }

        const params = [date, context || DEFAULT_TIMELINE_CONTEXT];
        const visibility = getVisibleBookingScope(req.user, params, 'b');
        const bookings = await pool.query(
            `SELECT b.id, b.room, b.time, b.duration, b.label, b.program_code, b.program_name,
                    b.group_name, b.linked_to, b.customer_id, b.business_context,
                    c.name AS customer_name,
                    bg.id AS banquet_group_id,
                    CASE WHEN bg.id IS NOT NULL THEN bgb.role ELSE NULL END AS banquet_group_role,
                    bg.primary_booking_id AS banquet_group_primary_booking_id,
                    bg.customer_id AS banquet_group_customer_id
             FROM bookings b
             LEFT JOIN customers c
               ON c.id = b.customer_id
              AND COALESCE(c.business_context, '${DEFAULT_TIMELINE_CONTEXT}') = COALESCE(b.business_context, '${DEFAULT_TIMELINE_CONTEXT}')
             LEFT JOIN banquet_group_bookings bgb
               ON bgb.booking_id = b.id
              AND COALESCE(bgb.business_context, '${DEFAULT_TIMELINE_CONTEXT}') = COALESCE(b.business_context, '${DEFAULT_TIMELINE_CONTEXT}')
             LEFT JOIN banquet_groups bg
               ON bg.id = bgb.group_id
              AND COALESCE(bg.business_context, '${DEFAULT_TIMELINE_CONTEXT}') = COALESCE(b.business_context, '${DEFAULT_TIMELINE_CONTEXT}')
              AND LOWER(COALESCE(NULLIF(BTRIM(bg.status), ''), 'active')) = 'active'
             WHERE b.date = $1 AND COALESCE(b.business_context, '${DEFAULT_TIMELINE_CONTEXT}') = $2 AND ${activeBookingStatusSql('b')}
             ${visibility.sql}`,
            params
        );

        const reqStart = timeToMinutes(time);
        const reqEnd = reqStart + dur;
        const excludeId = String(req.query.excludeId || req.query.exclude_id || '').trim();

        const occupiedRooms = new Set();
        for (const b of bookings.rows) {
            if (excludeId && String(b.id || '') === excludeId) continue;
            if (!b.room) continue;
            const bStart = timeToMinutes(b.time);
            const bEnd = bStart + (b.duration || 0);
            if (reqStart < bEnd && reqEnd > bStart) {
                occupiedRooms.add(b.room);
            }
        }

        const dayBookingsByRoom = {};
        for (const b of bookings.rows) {
            if (excludeId && String(b.id || '') === excludeId) continue;
            if (!b.room || String(b.linked_to || '').trim()) continue;
            if (!dayBookingsByRoom[b.room]) dayBookingsByRoom[b.room] = [];
            const customerName = b.customer_name || b.group_name || b.label || b.program_name || b.program_code || b.id;
            dayBookingsByRoom[b.room].push({
                id: b.id,
                time: b.time,
                duration: b.duration || 0,
                customerName,
                label: b.label || null,
                programName: b.program_name || null,
                customerId: b.customer_id ?? null,
                room: b.room || null,
                businessContext: b.business_context || context || DEFAULT_TIMELINE_CONTEXT,
                banquetGroupId: b.banquet_group_id || null,
                banquetGroupRole: b.banquet_group_role || null,
                banquetGroupPrimaryBookingId: b.banquet_group_primary_booking_id || null,
                banquetGroupCustomerId: b.banquet_group_customer_id ?? null,
                isBanquetGroupMember: Boolean(b.banquet_group_id),
                isBanquetPrimary: Boolean(
                    b.banquet_group_primary_booking_id
                    && String(b.banquet_group_primary_booking_id) === String(b.id)
                )
            });
        }
        Object.values(dayBookingsByRoom).forEach(roomBookings => {
            roomBookings.sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')) || String(a.id || '').localeCompare(String(b.id || '')));
        });
        res.json({ free: [], occupied: [], total: 0, rooms: [], dayBookingsByRoom: {} });
    } catch (err) {
        log.error('Free rooms error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v39.8: /version and /health moved before auth middleware (see above)

// v39.8: /health moved before auth middleware (see above)

function bookingTaskRuleHandler(handler, { writable = false } = {}) {
    return async (req, res) => {
        const scope = resolveBusinessScope(req);
        if (!requireBusinessScope(req, res, scope)) return;
        if ((writable || req.method === 'PUT') && !requireWritableBusinessScope(req, res, scope)) return;
        if (scope.mode !== 'single') {
            return res.status(400).json({ success: false, code: 'BOOKING_TASK_RULE_SINGLE_BUSINESS_REQUIRED' });
        }
        try {
            await handler(req, res, scope.activeContext);
        } catch (error) {
            if (!error.status) log.error('Booking task rule request failed', error);
            res.status(error.status || 500).json({
                success: false,
                code: error.status ? error.code : 'BOOKING_TASK_RULE_FAILED',
                ...(error.field ? { field: error.field } : {}),
                ...(error.conflict ? { conflict: error.conflict } : {})
            });
        }
    };
}

router.get('/booking-task-rules', requireAction('settings.advanced.manage'), requireSettingsManagement, bookingTaskRuleHandler(async (req, res, context) => {
    const [document, products, professions, legacyRules, eventRules, lastTasks] = await Promise.all([
        readBookingTaskRules(pool, context),
        pool.query(`SELECT id, name, category FROM products
                    WHERE COALESCE(business_context, 'event_genix') = $1 AND is_active IS TRUE ORDER BY name`, [context]),
        pool.query('SELECT key, title, department FROM hr_professions WHERE is_active IS TRUE ORDER BY sort_order, title'),
        pool.query(`SELECT id, name, trigger_type AS trigger, is_active FROM automation_rules
                    WHERE ${legacyConfigBusinessSql('trigger_condition')} = $1 AND actions @> '[{"type":"create_task"}]'::jsonb ORDER BY name, id LIMIT 500`, [context]),
        pool.query(`SELECT id, name, trigger_event AS trigger, is_active FROM rule_definitions
                    WHERE trigger_event LIKE 'booking.%'
                      AND ${legacyConfigBusinessSql('conditions')} = $1
                      AND actions @> '[{"type":"create_task"}]'::jsonb ORDER BY name, id LIMIT 500`, [context]),
        pool.query(`SELECT DISTINCT ON (control_meta #>> '{bookingRule,ruleId}')
                       control_meta #>> '{bookingRule,ruleId}' AS rule_id, id, status, created_at AT TIME ZONE 'UTC' AS created_at
                    FROM tasks WHERE business_context = $1 AND source_module IN ('booking_task_rules', 'booking_day_task_rules')
                    ORDER BY control_meta #>> '{bookingRule,ruleId}', id DESC`, [context])
    ]);
    const sources = [
        ...legacyRules.rows.map(rule => ({ ...rule, source: 'booking_settings' })),
        ...eventRules.rows.map(rule => ({ ...rule, source: 'booking_events' }))
    ];
    const byRule = new Map(lastTasks.rows.map(task => [task.rule_id, task]));
    const rules = document.rules.map(rule => ({ ...rule, lastTask: byRule.get(rule.id) || null }));
    res.json({ success: true, ...document, rules, products: products.rows, professions: professions.rows, sources });
}));

router.put('/booking-task-rules', requireAction('settings.advanced.manage'), requireSettingsManagement, bookingTaskRuleHandler(async (req, res, context) => {
    const { id, expectedRevision, rule } = req.body || {};
    if (rule?.operation === BOOKING_DAY_OPERATION && rule.state !== 'paused') {
        const candidate = normalizeBookingTaskRule(rule, context);
        const owners = await getAssignableTaskOwners([candidate.assignment.userId], {
            pool, businessContext: context, actor: req.user
        });
        if (!owners.length) {
            return res.status(400).json({ success: false, code: 'BOOKING_DAY_OWNER_UNAVAILABLE', field: 'assignment.userId' });
        }
    }
    const saved = await saveBookingTaskRule(pool, {
        id, expectedRevision, input: rule, businessContext: context, actorUserId: req.user.id
    });
    res.json({ success: true, ...saved });
}));

router.get('/booking-task-rules/history', requireAction('settings.advanced.manage'), requireSettingsManagement, bookingTaskRuleHandler(async (req, res, context) => {
    const { before } = req.query;
    if (before !== undefined && (typeof before !== 'string' || !/^[1-9]\d{0,17}$/.test(before))) {
        return res.status(400).json({ success: false, code: 'BOOKING_DAY_HISTORY_CURSOR_INVALID' });
    }
    res.json({ success: true, ...await listBookingDayTaskRuns(pool, context, before || null) });
}));

router.get('/booking-task-rules/bookings', requireAction('settings.advanced.manage'), requireSettingsManagement, bookingTaskRuleHandler(async (req, res, context) => {
    const search = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (search.length < 2 || search.length > 80) return res.json({ success: true, bookings: [] });
    const bookings = await searchRuleBookings(pool, { businessContext: context, actor: req.user, search });
    res.json({ success: true, bookings });
}));

router.post('/booking-task-rules/link', requireAction('settings.advanced.manage'), requireSettingsManagement, bookingTaskRuleHandler(async (req, res, context) => {
    const { operation, bookingId, keep, merge } = req.body || {};
    const result = await reviewBookingActionLink(pool, {
        businessContext: context, operation, bookingId, keep, merge, actor: req.user
    });
    res.json({ success: true, ...result });
}, { writable: true }));

router.post('/booking-task-rules/preview', requireAction('settings.advanced.manage'), requireSettingsManagement, bookingTaskRuleHandler(async (req, res, context) => {
    const { id, bookingId, rule } = req.body || {};
    if (typeof bookingId !== 'string' || !bookingId.trim() || bookingId.length > 50) {
        return res.status(400).json({ success: false, code: 'BOOKING_TASK_RULE_BOOKING_REQUIRED' });
    }
    const candidate = { ...normalizeBookingTaskRule(rule, context), id };
    const [booking, document] = await Promise.all([
        loadCanonicalRuleBooking(pool, candidate.operation, { bookingId: bookingId.trim(), businessContext: context, actor: req.user }),
        readBookingTaskRules(pool, context)
    ]);
    if (!booking) return res.status(404).json({ success: false, code: 'BOOKING_TASK_RULE_BOOKING_NOT_FOUND' });
    const decision = await evaluateRuleBooking(pool, candidate, booking, { actor: req.user });
    const plan = candidate.operation === BOOKING_DAY_OPERATION
        ? { eventReceivedAt: booking.created_at, bookingId: booking.id }
        : await describeBookingRulePlan(pool, candidate, booking, decision, req.user);
    const current = await conflictingBookingTaskRule(pool, document.rules, candidate);
    const overlappingBooking = decision.outcome === 'skip' ? null : booking;
    let conflict;
    if (current) {
        const otherDecision = overlappingBooking && await evaluateRuleBooking(pool, current, booking, { actor: req.user });
        conflict = { id: current.id, name: current.name, source: 'booking_task_rules',
            bookingId: otherDecision && otherDecision.outcome !== 'skip' ? booking.id : null };
    } else {
        const legacy = await conflictingLegacyTableRule(pool, candidate, overlappingBooking);
        conflict = legacy ? { ...legacy, bookingId: legacy.bookingId || null } : null;
    }
    res.json({ success: true, decision, plan, conflict });
}));

// v8.3: Automation rules CRUD
function automationRuleJson(value, array) {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) !== array) {
        throw Object.assign(new Error('Invalid automation rule JSON'), { status: 400 });
    }
    if (array && (!parsed.length || parsed.some(action => typeof action?.type !== 'string' || !action.type.trim()
        || (action.type === 'create_task' && (typeof action.title !== 'string' || !action.title.trim()))))) {
        throw Object.assign(new Error('Invalid automation rule action'), { status: 400 });
    }
    return parsed;
}

function refuseParkDestination(res) {
    return res.status(403).json({ code: 'park_records_only',
        error: 'Група Telegram і підрядники належать ПАРКУ. Оберіть для правила іншу дію.' });
}

router.get('/automation-rules', requireAction('settings.advanced.manage'), requireSettingsManagement, checkLegacyRuleScope, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT automation_rules.*, ${legacyConfigBusinessSql('trigger_condition')} AS business_context
             FROM automation_rules WHERE ${legacyConfigBusinessSql('trigger_condition')} = ANY($1::text[])
             ORDER BY created_at DESC LIMIT 500`,
            [req.legacyRuleScope.selectedContexts]
        );
        res.json(result.rows);
    } catch (err) {
        if (err.message.includes('does not exist')) return res.json([]);
        log.error('Automation rules get error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/automation-rules', requireAction('settings.advanced.manage'), requireSettingsManagement, checkLegacyRuleScope, async (req, res) => {
    try {
        const { name, trigger_type, trigger_condition, actions, days_before } = req.body;
        if (!name || !trigger_condition || !actions) {
            return res.status(400).json({ error: 'name, trigger_condition, actions required' });
        }
        const filters = automationRuleJson(trigger_condition, false);
        const entries = automationRuleJson(actions, true);
        const context = req.legacyRuleScope.activeContext;
        if (ruleWritesToPark(context, entries)) return refuseParkDestination(res);
        const result = await withLegacyBookingRuleWrite(pool, {
            source: 'booking_settings', context, filters, actions: entries, isActive: true
        }, client => client.query(
            `INSERT INTO automation_rules (name, trigger_type, trigger_condition, actions, days_before, business_context)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [name, trigger_type || 'booking_create', JSON.stringify(filters), JSON.stringify(entries), days_before || 0, context]
        ));
        res.json({ success: true, rule: result.rows[0] });
    } catch (err) {
        if (err.status === 409) return res.status(409).json({ code: err.code, error: 'Увімкнене правило вже створює цю задачу.' });
        if (err.status === 400 || err instanceof SyntaxError) return res.status(400).json({ error: 'Перевірте умови та дії правила.' });
        log.error('Automation rule create error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.put('/automation-rules/:id', requireAction('settings.advanced.manage'), requireSettingsManagement, checkLegacyRuleScope, async (req, res) => {
    try {
        const { id } = req.params;
        const { name, trigger_type, trigger_condition, actions, days_before, is_active } = req.body;
        const filters = automationRuleJson(trigger_condition, false);
        const entries = automationRuleJson(actions, true);
        const context = req.legacyRuleScope.activeContext;
        if (ruleWritesToPark(context, entries)) return refuseParkDestination(res);
        const existing = await pool.query(`SELECT id FROM automation_rules WHERE id=$1 AND ${legacyConfigBusinessSql('trigger_condition')}=$2`, [id, context]);
        if (!existing.rows.length) return res.status(404).json({ error: 'Правило більше не існує.' });
        const result = await withLegacyBookingRuleWrite(pool, {
            source: 'booking_settings', context, filters, actions: entries, isActive: is_active !== false
        }, client => client.query(
            `UPDATE automation_rules SET name=$1, trigger_type=$2, trigger_condition=$3, actions=$4, days_before=$5, is_active=$6, business_context=$8
             WHERE id=$7 AND ${legacyConfigBusinessSql('trigger_condition')}=$8 RETURNING id, is_active`,
            [name, trigger_type || 'booking_create', JSON.stringify(filters), JSON.stringify(entries), days_before || 0, is_active !== false, id, context]
        ));
        if (!result.rows.length) return res.status(404).json({ error: 'Правило більше не існує.' });
        res.json({ success: true, rule: result.rows[0] });
    } catch (err) {
        if (err.status === 409) return res.status(409).json({ code: err.code, error: 'Увімкнене правило вже створює цю задачу.' });
        if (err.status === 400 || err instanceof SyntaxError) return res.status(400).json({ error: 'Перевірте умови та дії правила.' });
        log.error('Automation rule update error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.delete('/automation-rules/:id', requireAction('settings.advanced.manage'), requireSettingsManagement, checkLegacyRuleScope, async (req, res) => {
    try {
        await pool.query(`DELETE FROM automation_rules WHERE id = $1 AND ${legacyConfigBusinessSql('trigger_condition')} = $2`,
            [req.params.id, req.legacyRuleScope.activeContext]);
        res.json({ success: true });
    } catch (err) {
        log.error('Automation rule delete error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v17.9.0: System status — management-only comprehensive health dashboard
router.get('/system-status', requireAction('settings.advanced.manage'), requireSettingsManagement, async (req, res) => {
    try {
        const startMs = Date.now();

        // DB table counts for key entities
        // v19.10: Use hardcoded Set to ensure only known table names are used (prevent SQL injection)
        const ALLOWED_STATUS_TABLES = new Set(['bookings', 'users', 'tasks', 'customers', 'finance_transactions', 'staff', 'certificates', 'contractors', 'warehouse_stock', 'procurement_lists']);
        const counts = {};
        for (const t of ALLOWED_STATUS_TABLES) {
            try {
                const r = await pool.query(`SELECT COUNT(*)::int AS c FROM "${t}"`);
                counts[t] = r.rows[0].c;
            } catch { counts[t] = null; }
        }

        // Last backup — from settings or action log
        let lastBackup = null;
        try {
            const bkpR = await pool.query(
                "SELECT created_at FROM user_action_log WHERE action = 'api:POST' AND target LIKE '%backup%' ORDER BY created_at DESC LIMIT 1"
            );
            if (bkpR.rows.length > 0) lastBackup = bkpR.rows[0].created_at;
        } catch { /* ignore */ }

        // Active users in last 24h
        let activeUsers24h = 0;
        try {
            const auR = await pool.query(
                "SELECT COUNT(DISTINCT username)::int AS c FROM user_action_log WHERE created_at > NOW() - INTERVAL '24 hours'"
            );
            activeUsers24h = auR.rows[0].c;
        } catch { /* ignore */ }

        // Recent API errors (4xx/5xx in last hour)
        let recentErrors = 0;
        try {
            const errR = await pool.query(
                "SELECT COUNT(*)::int AS c FROM user_action_log WHERE created_at > NOW() - INTERVAL '1 hour' AND meta->>'status' >= '400'"
            );
            recentErrors = errR.rows[0].c;
        } catch { /* ignore */ }

        // Migrations
        let migrations = [];
        try {
            const mgR = await pool.query('SELECT version, applied_at FROM schema_migrations ORDER BY applied_at DESC LIMIT 5');
            migrations = mgR.rows;
        } catch { /* ignore */ }

        const mem = process.memoryUsage();

        res.json({
            ok: true,
            checked_at: new Date().toISOString(),
            elapsed_ms: Date.now() - startMs,
            database: { connected: true, counts },
            activity: { active_users_24h: activeUsers24h, recent_errors_1h: recentErrors },
            backup: { last_triggered: lastBackup },
            memory_mb: {
                rss: Math.round(mem.rss / 1024 / 1024),
                heap_used: Math.round(mem.heapUsed / 1024 / 1024),
                heap_total: Math.round(mem.heapTotal / 1024 / 1024),
            },
            uptime_hours: Math.round(process.uptime() / 3600 * 10) / 10,
            node_version: process.version,
            migrations,
        });
    } catch (err) {
        log.error(`System status error: ${err.message}`);
        res.status(500).json({ ok: false, error: err.message });
    }
});

module.exports = router;
