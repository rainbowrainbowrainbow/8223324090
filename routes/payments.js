'use strict';

const router = require('express').Router();
const { pool } = require('../db');
const { requestSharedTestDrain, requestSharedTestResume } = require('../services/payments/sharedTestDayService');
const authMiddleware = require('../middleware/auth');
const { authenticateToken, requireAction, canUseAction } = authMiddleware;
const { canAccessBusinessContext } = require('../services/businessContext');
const {
    cancelDraftPaymentOrder,
    confirmPaymentOrder,
    createAdmissionTicketPaymentOrder,
    getPaymentOrderDetails,
    paymentErrorResponse
} = require('../services/payments/paymentService');
const { createCatalogSalePaymentOrder, listCatalogDiscounts, listCatalogItems, scopeForBusiness } = require('../services/payments/catalogSaleService');
const { listCashierBindings, listSelectableCashiers, updateCashierBinding } = require('../services/payments/cashierBindingAdminService');
const {
    approveServiceOut,
    autoCloseShift,
    cashierOperationsErrorResponse,
    cancelServiceOutRequest,
    closeShift,
    createFullRefund,
    createReconciliationRevision,
    createServiceIn,
    createServiceOutRequest,
    createXReport,
    enrollFiscalActionPin,
    getServiceOutRequest,
    getOperationalReport,
    getXReportStatus,
    getXReportText,
    getZReportText,
    listServiceOutRequests,
    loadPilotRegisterState,
    recordOpeningCash,
    recoverServiceOutRequest,
    applyPhase1CloseReadiness,
    verifyOwnFiscalActionPin
} = require('../services/payments/cashierOperationsService');
const {
    PaymentReadinessError,
    loadCheckboxSalesReport,
    listUnresolvedPaymentOrders,
    loadOperationalHealth,
    loadReadinessState,
    listOperationalIncidents,
    normalizeUnresolvedPagination,
    probeCheckboxReadiness,
    readinessErrorResponse,
    requestPhase1ShiftClose,
    updateOperationalIncidentStatus
} = require('../services/payments/paymentReadinessService');
const {
    isCashierProEnabled,
    isParkDarTestServiceOutEnabled,
    isParkDarTestXzEnabled,
    isCheckboxIntegrationEnabled
} = require('../services/checkbox/config');
const {
    assertNoClientFiscalRouteOverride,
    listFiscalSaleRouteOptions,
    resolveFiscalSaleRoute
} = require('../services/payments/fiscalSaleRouteService');
const {
    listTerminalCashiers,
    loadTerminalSessionForAction,
    loginTerminalCashier,
    getTerminalSession,
    lockTerminalSession,
    endTerminalSession,
    openTerminalSession,
    sessionIdFromRequest,
    sessionVersionFromRequest,
    terminalErrorResponse
} = require('../services/payments/cashierTerminalSessionService');

router.use(authenticateToken);

function requireFiscalActionPinAccess(req, res, next) {
    if (canUseAction(req.user, 'fiscal.configure') || canUseAction(req.user, 'fiscal.test.pin.manage')) return next();
    return res.status(403).json({ success: false, error: 'fiscal_capability_denied', message: 'User lacks the required fiscal PIN capability', details: { action: 'fiscal.test.pin.manage' } });
}
function canReadOwnActionPinBinding(user) { return canUseAction(user, 'payments.view'); }

function requireActionOrTerminal(action) {
    const legacyGuard = requireAction(action);
    return (req, res, next) => {
        if (sessionIdFromRequest(req)) return next();
        return legacyGuard(req, res, next);
    };
}

async function terminalSessionForMutation(req, action) {
    const terminalSessionId = sessionIdFromRequest(req);
    if (!terminalSessionId) return null;
    return loadTerminalSessionForAction({
        user: req.user,
        sessionId: terminalSessionId,
        action,
        businessContext: req.body?.businessContext || req.body?.business_context || req.query?.businessContext || req.query?.business_context || null,
        routeOptionId: routeOptionIdFromRequest(req),
        expectedVersion: sessionVersionFromRequest(req) || -1
    });
}

function idempotencyKeyFromRequest(req) {
    return req.get('Idempotency-Key') || req.get('idempotency-key') || '';
}

function localManualQaStatus(env = process.env, businessContext) {
    const enabled = String(env.EVENTGENIX_LOCAL_MANUAL_QA || '').trim().toLowerCase() === 'true';
    if (!enabled) return null;
    const safe = env.NODE_ENV === 'test'
        && String(env.REQUIRE_ISOLATED_TEST_TARGET || '').trim().toLowerCase() === 'true'
        && String(env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER || '').trim().toLowerCase() === 'true'
        && String(env.CHECKBOX_LOCAL_QA_FETCH_SHIM_ACTIVE || '').trim().toLowerCase() === 'true'
        && String(env.CHECKBOX_INTEGRATION_ENABLED || '').trim().toLowerCase() === 'true'
        && String(env.CHECKBOX_ACCEPT_PAYMENTS_ENABLED || '').trim().toLowerCase() === 'true'
        && Number.isSafeInteger(Number(env.CHECKBOX_LOCAL_QA_MOCK_PORT))
        && Number(env.CHECKBOX_LOCAL_QA_MOCK_PORT) > 0;
    if (!safe) return { enabled: false };
    const scope = scopeForBusiness(businessContext);
    return {
        enabled: true,
        providerMode: 'loopback_mock',
        externalNetwork: false,
        acceptanceScope: 'process_only',
        businessContext: scope.crmProfileKey,
        locationAlias: scope.locationAlias,
        registerAlias: scope.registerAlias
    };
}

function fiscalScopeValueFromRequest(req, camelKey, snakeKey) {
    return req.body?.[camelKey]
        ?? req.body?.[snakeKey]
        ?? req.query?.[camelKey]
        ?? req.query?.[snakeKey]
        ?? null;
}

function routeOptionIdFromRequest(req) {
    return req.body?.routeOptionId
        ?? req.body?.route_option_id
        ?? req.query?.routeOptionId
        ?? req.query?.route_option_id
        ?? req.get('X-Fiscal-Route-Option')
        ?? null;
}

function cashierBindingIdFromRequest(req) {
    const value = req.body?.cashierBindingId
        ?? req.body?.cashier_binding_id
        ?? req.query?.cashierBindingId
        ?? req.query?.cashier_binding_id
        ?? null;
    if (value == null || value === '') return null;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw Object.assign(new Error('Cashier binding option is invalid'), {
            name: 'FiscalSaleRouteError',
            code: 'cashier_binding_id_invalid',
            status: 422
        });
    }
    return id;
}

function readinessTenderFromRequest(req) {
    return req.body?.requiredTender
        ?? req.body?.required_tender
        ?? req.body?.tender
        ?? req.query?.requiredTender
        ?? req.query?.required_tender
        ?? req.query?.tender
        ?? null;
}

async function resolvePaymentFiscalScope(req) {
    const input = { ...(req.query || {}), ...(req.body || {}) };
    assertNoClientFiscalRouteOverride(input);
    const requestedBusiness = String(
        fiscalScopeValueFromRequest(req, 'businessContext', 'business_context') || ''
    ).trim().toLowerCase();
    const routeOptionId = String(routeOptionIdFromRequest(req) || '').trim();
    if (!requestedBusiness || !routeOptionId) {
        throw Object.assign(new Error('Business context and safe fiscal register option are required'), {
            name: 'FiscalSaleRouteError',
            code: 'fiscal_route_option_required',
            status: 422
        });
    }
    const route = await resolveFiscalSaleRoute({
        user: req.user,
        routeOptionId,
        businessContext: requestedBusiness
    });
    require('../services/payments/fiscalSaleRouteService').assertTestCashierAction({
        user: req.user, route, action: 'payments.view', bindingId: cashierBindingIdFromRequest(req)
    });
    return {
        crmProfileKey: route.mapping.crm_profile_key,
        locationAlias: route.mapping.location_alias,
        registerAlias: route.mapping.register_alias,
        authorizationCrmProfileKey: route.businessContext,
        businessContext: route.businessContext,
        routeOptionId: route.routeOptionId,
        cashierBindingId: cashierBindingIdFromRequest(req) || route.cashierBinding?.id || null
    };
}

function projectReadinessForViewer(_user, readiness = {}) {
    return {
        readinessCode: readiness.readinessCode || 'unknown',
        requiredTender: readiness.requiredTender || null,
        integrationReady: readiness.integrationReady === true,
        providerReady: readiness.providerReady === true,
        providerIdentityVerified: readiness.providerIdentityVerified === true,
        registerActive: readiness.registerActive === true,
        cashierReady: readiness.cashierReady === true,
        signatureCertificateReady: readiness.signatureCertificateReady === true,
        taxMappingReady: readiness.taxMappingReady === true,
        providerUnavailable: readiness.providerUnavailable === true,
        staleReadiness: readiness.staleReadiness !== false,
        shiftState: readiness.shiftState || 'unknown',
        paymentPermissionWarning: readiness.paymentPermissionWarning || null,
        unreportedPaymentPermissions: Array.isArray(readiness.unreportedPaymentPermissions)
            ? readiness.unreportedPaymentPermissions
            : [],
        deniedPaymentPermissions: Array.isArray(readiness.deniedPaymentPermissions)
            ? readiness.deniedPaymentPermissions
            : [],
        contextMismatchReasons: Array.isArray(readiness.contextMismatchReasons)
            ? readiness.contextMismatchReasons
            : [],
        checkedAt: readiness.checkedAt || null,
        expiresAt: readiness.expiresAt || null
    };
}

function projectPilotRegisterStateForViewer(user, localState = {}, readiness = {}, phase1Close = null) {
    return {
        cashierProEnabled: localState.cashierProEnabled === true,
        fiscalProfileId: localState.fiscalProfileId ?? null,
        fiscalLocationId: localState.fiscalLocationId ?? null,
        fiscalRegisterId: localState.fiscalRegisterId ?? null,
        crmProfileKey: localState.crmProfileKey || null,
        legalEntityName: localState.legalEntityName || null,
        locationAlias: localState.locationAlias || null,
        registerAlias: localState.registerAlias || null,
        registerDisplayName: localState.registerDisplayName || null,
        shift: localState.shift || null,
        phase1Close,
        sharedTestDay: localState.sharedTestDay || null,
        checklist: null,
        requiredTender: readiness.requiredTender || null,
        readiness: projectReadinessForViewer(user, readiness),
        readinessCode: readiness.readinessCode || 'unknown',
        integrationReady: readiness.integrationReady === true,
        connection: readiness.connection || null
    };
}

function projectPaymentOrderDetailsForViewer(_user, details = {}) {
    const order = details.order ? { ...details.order } : details.order;
    if (order?.confirmationSnapshot && typeof order.confirmationSnapshot === 'object') {
        const {
            provider_context,
            providerContext,
            fiscal_configuration_hash,
            fiscalConfigurationHash,
            ...cashierConfirmationSnapshot
        } = order.confirmationSnapshot;
        order.confirmationSnapshot = cashierConfirmationSnapshot;
    }
    const fiscalOperation = details.fiscalOperation ? {
        operationType: details.fiscalOperation.operationType || null,
        status: details.fiscalOperation.status || null,
        providerStatus: details.fiscalOperation.providerStatus || null,
        amountMinor: details.fiscalOperation.amountMinor ?? null,
        currency: details.fiscalOperation.currency || null,
        lastErrorCode: details.fiscalOperation.lastErrorCode || null,
        sentAt: details.fiscalOperation.sentAt || null,
        completedAt: details.fiscalOperation.completedAt || null,
        nextStatusCheckAt: details.fiscalOperation.nextStatusCheckAt || null
    } : details.fiscalOperation;
    const outboxJob = details.outboxJob ? {
        status: details.outboxJob.status || null,
        attempts: details.outboxJob.attempts ?? null,
        maxAttempts: details.outboxJob.maxAttempts ?? null,
        nextRunAt: details.outboxJob.nextRunAt || null,
        lastErrorCode: details.outboxJob.lastErrorCode || null
    } : details.outboxJob;
    const receipts = Array.isArray(details.receipts) ? details.receipts.map(receipt => {
        const {
            id,
            fiscalOperationId,
            paymentOrderId,
            providerSnapshot,
            providerReceiptId,
            provider,
            ...cashierReceipt
        } = receipt || {};
        return cashierReceipt;
    }) : [];
    return {
        ...details,
        progress: details.progress ? {
            stage: details.progress.stage,
            stageUpdatedAt: details.progress.stageUpdatedAt ?? null,
            lastCheckAt: details.progress.lastCheckAt ?? null,
            nextCheckAt: details.progress.nextCheckAt ?? null,
            waitDeadlineAt: details.progress.waitDeadlineAt ?? null,
            attentionReason: details.progress.attentionReason ?? null
        } : null,
        order,
        items: Array.isArray(details.items) ? details.items.map(item => {
            const {
                taxReference,
                taxCode,
                taxRateBps,
                providerTaxId,
                itemSnapshot,
                ...cashierItem
            } = item || {};
            return cashierItem;
        }) : [],
        fiscalOperation,
        outboxJob,
        receipts
    };
}

function projectPaymentMutationResultForViewer(user, result = {}) {
    const {
        attemptId,
        fiscalOperationId,
        outboxJobId,
        providerRequestUuid,
        ...cashierResult
    } = result;
    return {
        ...cashierResult,
        order: projectPaymentOrderDetailsForViewer(user, { order: result.order }).order
    };
}

function projectReadinessErrorForViewer(_user, response = {}) {
    if (!response.body) return response;
    const { details, ...publicBody } = response.body;
    const safeDetails = details && typeof details === 'object' && !Array.isArray(details)
        ? {
            readinessCode: details.readinessCode || details.readiness_code || undefined,
            shiftState: details.shiftState || details.shift_state || undefined,
            staleReadiness: typeof details.staleReadiness === 'boolean' ? details.staleReadiness : undefined,
            providerUnavailable: typeof details.providerUnavailable === 'boolean' ? details.providerUnavailable : undefined,
            paymentPermissionWarning: details.paymentPermissionWarning || details.payment_permission_warning || undefined,
            requiredTender: details.requiredTender || details.required_tender || undefined,
            unreportedPaymentPermissions: Array.isArray(details.unreportedPaymentPermissions)
                ? details.unreportedPaymentPermissions
                : (Array.isArray(details.unreported_payment_permissions) ? details.unreported_payment_permissions : undefined),
            deniedPaymentPermissions: Array.isArray(details.deniedPaymentPermissions)
                ? details.deniedPaymentPermissions
                : (Array.isArray(details.denied_payment_permissions) ? details.denied_payment_permissions : undefined),
            contextMismatchReasons: Array.isArray(details.contextMismatchReasons)
                ? details.contextMismatchReasons
                : (Array.isArray(details.context_mismatch_reasons) ? details.context_mismatch_reasons : undefined),
            expectedMinor: details.expectedMinor,
            actualMinor: details.actualMinor,
            differenceMinor: details.differenceMinor
        }
        : null;
    if (safeDetails) {
        Object.keys(safeDetails).forEach(key => {
            if (safeDetails[key] === undefined) delete safeDetails[key];
        });
        if (Object.keys(safeDetails).length) publicBody.details = safeDetails;
    }
    return { ...response, body: publicBody };
}

function projectUnresolvedOrdersForViewer(_user, result = {}) {
    const {
        fiscalProfileId,
        fiscalLocationId,
        fiscalRegisterId,
        ...publicResult
    } = result || {};
    return {
        ...publicResult,
        fiscalProfileId,
        fiscalLocationId,
        fiscalRegisterId,
        orders: Array.isArray(result.orders) ? result.orders.map(order => {
            const {
                orderKey,
                fiscalOperationId,
                providerOperationId,
                outboxJobId,
                ...publicOrder
            } = order || {};
            return publicOrder;
        }) : []
    };
}

function projectSalesReportForViewer(_user, result = {}) {
    const { fiscalProfileId, fiscalLocationId, fiscalRegisterId, ...publicResult } = result;
    return {
        ...publicResult,
        orders: Array.isArray(result.orders) ? result.orders.map(order => {
            const { orderKey, providerReceiptId, ...publicOrder } = order || {};
            return publicOrder;
        }) : []
    };
}

function projectIncidentDetails(details = {}) {
    const source = details && typeof details === 'object' && !Array.isArray(details) ? details : {};
    const projected = {};
    for (const key of [
        'error_code',
        'readiness_code',
        'retryable',
        'unknown',
        'external_stage',
        'sanitized',
        'recovery_policy',
        'auto_resolved_reason'
    ]) {
        if (source[key] != null) projected[key] = source[key];
    }
    if (Array.isArray(source.mismatches)) {
        projected.mismatches = source.mismatches.map(value => String(value || '').slice(0, 80)).filter(Boolean).slice(0, 50);
    }
    return projected;
}

function projectIncidentsForViewer(_user, result = {}) {
    if (result.incident) {
        return {
            incident: {
                id: result.incident.id,
                status: result.incident.status,
                resolvedAt: result.incident.resolvedAt || null
            }
        };
    }
    return {
        incidents: Array.isArray(result.incidents) ? result.incidents.map(incident => ({
            id: incident.id,
            paymentOrderId: incident.paymentOrderId ?? null,
            severity: incident.severity || null,
            incidentType: incident.incidentType || null,
            status: incident.status || null,
            details: projectIncidentDetails(incident.details),
            createdAt: incident.createdAt || null,
            resolvedAt: incident.resolvedAt || null
        })) : []
    };
}

function projectOperationalHealthForViewer(_user, result = {}) {
    const { fiscalProfileId, fiscalLocationId, fiscalRegisterId, ...publicResult } = result;
    return publicResult;
}

function projectPhase1CloseResultForViewer(_user, result = {}) {
    return {
        replayed: result.replayed === true,
        fiscalShiftId: result.fiscalShiftId ?? null,
        status: result.status || null
    };
}

function projectServiceOutResultForViewer(_user, result = {}) {
    const {
        providerRequestUuid,
        approvalId,
        ...publicResult
    } = result || {};
    return publicResult;
}

function requireCashierProEnabled(req, res, next) {
    if (!isCashierProEnabled(process.env)) {
        return res.status(403).json({
            success: false,
            code: 'cashier_pro_disabled',
            error: 'Cashier PRO operations are disabled'
        });
    }
    return next();
}

class CashierProGateError extends Error {
    constructor(code, message, status = 403) {
        super(message || code);
        this.name = 'CashierProGateError';
        this.code = code;
        this.status = status;
    }
}

function booleanText(value) {
    if (typeof value === 'boolean') return value;
    const text = String(value ?? '').trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(text)) return true;
    if (['false', '0', 'no', 'off'].includes(text)) return false;
    return null;
}

function assertParkDarTestXzScope(row, { requestedRouteOptionId = null, user = null } = {}) {
    const routeOptionId = String(row?.route_option_id || '').trim();
    const businessContext = String(row?.business_context || '').trim();
    const requestedRoute = String(requestedRouteOptionId || '').trim();
    const routeExpectedIsTest = booleanText(row?.expected_is_test);
    const registerExpectedIsTest = booleanText(row?.register_expected_is_test);
    if (
        !['park_test', 'dar_test'].includes(routeOptionId)
        || !['event_genix', 'dar'].includes(businessContext)
        || String(row?.mode || '').trim() !== 'test'
        || routeExpectedIsTest !== true
        || registerExpectedIsTest !== true
        || String(row?.route_status || '').trim() !== 'active'
        || row?.route_feature_enabled !== true
        || row?.route_acceptance_enabled !== true
        || String(row?.register_status || '').trim() !== 'active'
        || row?.register_feature_enabled !== true
        || String(row?.provider || '').trim() !== 'checkbox'
        || !String(row?.shared_register_group || '').trim()
    ) {
        throw new CashierProGateError(
            'park_dar_test_xz_scope_invalid',
            'Narrow X/Z test gate requires the exact active PARK/DAR shared test Checkbox route'
        );
    }
    if (requestedRoute && requestedRoute !== routeOptionId) {
        throw new CashierProGateError(
            'park_dar_test_xz_route_mismatch',
            'Requested fiscal route does not match the shift test route'
        );
    }
    if (!canAccessBusinessContext(user, businessContext)) {
        throw new CashierProGateError(
            'fiscal_route_business_denied',
            'Business context is not available to this user'
        );
    }
    return { routeOptionId, businessContext };
}

async function loadParkDarTestXzScope({ shiftId, requestedRouteOptionId = null, user = null } = {}) {
    const numericShiftId = Number(shiftId);
    if (!Number.isSafeInteger(numericShiftId) || numericShiftId <= 0) {
        throw new CashierProGateError('shift_id_invalid', 'Fiscal shift id is invalid', 422);
    }
    const result = await pool.query(
        `SELECT
             fs.id AS shift_id,
             fs.business_context,
             fs.fiscal_profile_id,
             fs.fiscal_register_id,
             fsr.route_option_id,
             fsr.mode,
             fsr.expected_is_test,
             fsr.status AS route_status,
             fsr.feature_enabled AS route_feature_enabled,
             fsr.acceptance_enabled AS route_acceptance_enabled,
             fsr.shared_register_group,
             fr.provider,
             fr.status AS register_status,
             fr.feature_enabled AS register_feature_enabled,
             COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test
           FROM fiscal_shifts fs
           JOIN fiscal_registers fr
             ON fr.id = fs.fiscal_register_id
            AND fr.fiscal_profile_id = fs.fiscal_profile_id
           JOIN fiscal_sale_routes fsr
             ON fsr.fiscal_profile_id = fs.fiscal_profile_id
            AND fsr.fiscal_register_id = fs.fiscal_register_id
            AND fsr.business_context = fs.business_context
          WHERE fs.id = $1
            AND fsr.route_option_id IN ('park_test', 'dar_test')
            AND fsr.business_context IN ('event_genix', 'dar')
            AND fsr.mode = 'test'
            AND fsr.expected_is_test IS TRUE`,
        [numericShiftId]
    );
    if (result.rows.length !== 1) {
        throw new CashierProGateError(
            result.rows.length > 1 ? 'park_dar_test_xz_scope_ambiguous' : 'park_dar_test_xz_scope_missing',
            'Fiscal shift is not an exact PARK/DAR shared test X/Z scope'
        );
    }
    return assertParkDarTestXzScope(result.rows[0], { requestedRouteOptionId, user });
}

async function requireCashierProOrParkDarTestXzEnabled(req, res, next) {
    if (isCashierProEnabled(process.env)) return next();
    if (!isParkDarTestXzEnabled(process.env)) {
        return res.status(403).json({
            success: false,
            code: 'cashier_pro_disabled',
            error: 'Cashier PRO operations are disabled'
        });
    }
    try {
        await loadParkDarTestXzScope({
            shiftId: req.params.shiftId,
            requestedRouteOptionId: routeOptionIdFromRequest(req),
            user: req.user
        });
        return next();
    } catch (error) {
        return res.status(error.status || 403).json({
            success: false,
            code: error.code || 'park_dar_test_xz_scope_invalid',
            error: error.message || 'Narrow X/Z test gate denied this operation'
        });
    }
}

function requireServiceOutReadAccess(req, res, next) {
    if (!canUseAction(req.user, 'fiscal.service_out.request')
        && !canUseAction(req.user, 'fiscal.service_out.approve')) {
        return res.status(403).json({
            success: false,
            code: 'fiscal_capability_denied',
            error: 'Service-out access is not available'
        });
    }
    return next();
}

function requireServiceOutMutationEnabled(req, res, next) {
    if (!isCashierProEnabled(process.env) && !isParkDarTestServiceOutEnabled(process.env)) {
        return res.status(403).json({
            success: false,
            code: 'cashier_pro_disabled',
            error: 'Cashier PRO operations are disabled'
        });
    }
    return next();
}

function serviceOutBodyFromRequest(req) {
    const body = { ...(req.body || {}) };
    if (body.routeOptionId == null && body.route_option_id == null) {
        const routeOptionId = routeOptionIdFromRequest(req);
        if (routeOptionId) body.routeOptionId = routeOptionId;
    }
    if (body.businessContext == null && body.business_context == null) {
        const businessContext = req.query?.businessContext ?? req.query?.business_context ?? null;
        if (businessContext) body.businessContext = businessContext;
    }
    return body;
}

router.post('/admission-ticket/orders', requireAction('payments.create'), async (req, res) => {
    try {
        const originalBody = req.body || {};
        assertNoClientFiscalRouteOverride(originalBody);
        const routeOptionId = String(routeOptionIdFromRequest(req) || 'park_production').trim();
        const route = await resolveFiscalSaleRoute({
            user: req.user,
            routeOptionId,
            businessContext: originalBody.businessContext ?? originalBody.business_context ?? 'event_genix',
            requireMutationReady: true
        });
        if (route.businessContext !== 'event_genix') {
            throw Object.assign(new Error('Admission tickets are available only for PARK'), {
                name: 'FiscalSaleRouteError',
                code: 'admission_ticket_route_invalid',
                status: 409
            });
        }
        const body = {
            ...originalBody,
            crmProfileKey: route.mapping.crm_profile_key,
            locationAlias: route.mapping.location_alias,
            registerAlias: route.mapping.register_alias
        };
        delete body.routeOptionId;
        delete body.route_option_id;
        delete body.businessContext;
        delete body.business_context;
        const result = await createAdmissionTicketPaymentOrder({
            user: req.user,
            body,
            idempotencyKey: idempotencyKeyFromRequest(req),
            requireCheckboxIntegrationReady: true,
            fiscalRoute: route
        });
        return res.status(result.replayed ? 200 : 201).json({
            success: true,
            ...projectPaymentMutationResultForViewer(req.user, result)
        });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, paymentErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/catalog/orders', requireActionOrTerminal('payments.create'), async (req, res) => {
    try {
        if (!String(routeOptionIdFromRequest(req) || '').trim()) {
            throw Object.assign(new Error('Safe fiscal register option is required'), {
                name: 'FiscalSaleRouteError',
                code: 'fiscal_route_option_required',
                status: 422
            });
        }
        const terminalSession = await terminalSessionForMutation(req, 'payments.create');
        const result = await createCatalogSalePaymentOrder({
            user: req.user,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req),
            requireCheckboxIntegrationReady: true,
            terminalSession
        });
        return res.status(result.replayed ? 200 : 201).json({
            success: true,
            ...projectPaymentMutationResultForViewer(req.user, result)
        });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, paymentErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.get('/catalog/routes', requireAction('payments.view'), async (req, res) => {
    try {
        const routes = await listFiscalSaleRouteOptions({
            user: req.user,
            allowTestPinManage: canUseAction(req.user, 'fiscal.test.pin.manage'),
            allowTestPinRead: canReadOwnActionPinBinding(req.user)
        });
        return res.status(200).json({ success: true, routes });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/catalog/items', requireAction('payments.view'), async (req, res) => {
    try {
        assertNoClientFiscalRouteOverride(req.query || {});
        const items = await listCatalogItems({
            businessContext: req.query.businessContext || req.query.business_context,
            routeOptionId: routeOptionIdFromRequest(req),
            user: req.user
        });
        return res.status(200).json({ success: true, items });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/catalog/discounts', requireAction('payments.view'), async (req, res) => {
    try {
        assertNoClientFiscalRouteOverride(req.query || {});
        const discounts = await listCatalogDiscounts({
            businessContext: req.query.businessContext || req.query.business_context,
            routeOptionId: routeOptionIdFromRequest(req),
            user: req.user
        });
        return res.status(200).json({ success: true, discounts });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/local-qa-status', requireAction('payments.view'), (req, res) => {
    try {
        const status = localManualQaStatus(process.env, req.query.businessContext || req.query.business_context);
        if (!status) return res.status(404).json({ success: false, code: 'local_qa_disabled' });
        if (status.enabled !== true) return res.status(503).json({ success: false, code: 'local_qa_not_isolated' });
        return res.status(200).json({ success: true, ...status });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/terminal/sessions', async (req, res) => {
    try {
        const result = await openTerminalSession({
            user: req.user,
            businessContext: req.body?.businessContext || req.body?.business_context,
            routeOptionId: routeOptionIdFromRequest(req)
        });
        return res.status(201).json({ success: true, ...result });
    } catch (error) {
        const response = terminalErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/terminal/sessions/:sessionId', async (req, res) => {
    try {
        const result = await getTerminalSession({
            user: req.user,
            sessionId: req.params.sessionId
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = terminalErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/terminal/sessions/:sessionId/cashiers', async (req, res) => {
    try {
        const result = await listTerminalCashiers({
            user: req.user,
            sessionId: req.params.sessionId
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = terminalErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/terminal/sessions/:sessionId/cashier-login', async (req, res) => {
    try {
        const result = await loginTerminalCashier({
            user: req.user,
            sessionId: req.params.sessionId,
            bindingId: req.body?.bindingId || req.body?.binding_id,
            actionPin: req.body?.actionPin || req.body?.action_pin
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = terminalErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/terminal/sessions/:sessionId/lock', async (req, res) => {
    try {
        const result = await lockTerminalSession({
            user: req.user,
            sessionId: req.params.sessionId,
            expectedVersion: sessionVersionFromRequest(req)
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = terminalErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/terminal/sessions/:sessionId/end', async (req, res) => {
    try {
        const result = await endTerminalSession({
            user: req.user,
            sessionId: req.params.sessionId,
            expectedVersion: sessionVersionFromRequest(req)
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = terminalErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/catalog/cashiers', requireAction('payments.create'), async (req, res) => {
    try {
        assertNoClientFiscalRouteOverride(req.query || {});
        const cashiers = await listSelectableCashiers({
            businessContext: req.query.businessContext || req.query.business_context,
            routeOptionId: routeOptionIdFromRequest(req),
            user: req.user
        });
        return res.status(200).json({ success: true, cashiers });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/fiscal-bindings/cashiers', async (req, res) => {
    try {
        const selfOnly = !(canUseAction(req.user, 'fiscal.configure') || canUseAction(req.user, 'fiscal.test.pin.manage'));
        if (selfOnly && !canReadOwnActionPinBinding(req.user)) return res.status(403).json({ success: false, error: 'fiscal_capability_denied', message: 'User lacks the required fiscal PIN capability', details: { action: 'payments.view' } });
        const cashiers = await listCashierBindings({
            user: req.user,
            businessContext: req.query.businessContext || req.query.business_context,
            routeOptionId: routeOptionIdFromRequest(req), selfOnly
        });
        return res.status(200).json({ success: true, cashiers });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.put('/fiscal-bindings/cashiers/:bindingId', requireAction('fiscal.configure'), async (req, res) => {
    try {
        const result = await updateCashierBinding({ bindingId: req.params.bindingId, body: req.body || {}, actorUserId: req.user?.id });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = paymentErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/orders/:orderId', requireAction('payments.view'), async (req, res) => {
    try {
        const result = await getPaymentOrderDetails({
            user: req.user,
            orderId: req.params.orderId
        });
        const projected = projectPaymentOrderDetailsForViewer(req.user, result);
        return res.status(200).json({
            success: true,
            ...projected,
            checkboxIntegrationEnabled: isCheckboxIntegrationEnabled(process.env),
            cashierProEnabled: isCashierProEnabled(process.env)
        });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, paymentErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/orders/:orderId/confirm', requireActionOrTerminal('payments.confirm_received'), async (req, res) => {
    try {
        const terminalSession = await terminalSessionForMutation(req, 'payments.confirm_received');
        const result = await confirmPaymentOrder({
            user: req.user,
            orderId: req.params.orderId,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req),
            requireCheckboxIntegrationReady: true,
            terminalSession
        });
        return res.status(200).json({
            success: true,
            ...projectPaymentMutationResultForViewer(req.user, result)
        });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, paymentErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/orders/:orderId/cancel', requireActionOrTerminal('payments.create'), async (req, res) => {
    try {
        const terminalSession = await terminalSessionForMutation(req, 'payments.create');
        const result = await cancelDraftPaymentOrder({
            user: req.user,
            orderId: req.params.orderId,
            idempotencyKey: idempotencyKeyFromRequest(req),
            terminalSession
        });
        return res.status(200).json({
            success: true,
            ...projectPaymentMutationResultForViewer(req.user, result)
        });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, paymentErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});


router.get('/pilot-register-state', requireAction('payments.view'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const [localState, readiness] = await Promise.all([
            loadPilotRegisterState({
                user: req.user,
                ...scope
            }),
            loadReadinessState({
                user: req.user,
                ...scope,
                requiredTender: readinessTenderFromRequest(req)
            })
        ]);
        const phase1Close = applyPhase1CloseReadiness(localState.phase1Close, readiness);
        return res.status(200).json({
            success: true,
            ...projectPilotRegisterStateForViewer(req.user, localState, readiness, phase1Close)
        });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/readiness/probe', requireAction('payments.view'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const result = await probeCheckboxReadiness({
            user: req.user,
            ...scope,
            requiredTender: readinessTenderFromRequest(req),
            force: req.body?.force === true || req.body?.force === 'true' || req.query.force === 'true'
        });
        return res.status(200).json({ success: true, ...projectReadinessForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.get('/unresolved-orders', requireAction('payments.view'), async (req, res) => {
    try {
        const pagination = normalizeUnresolvedPagination({
            page: req.query.page,
            pageSize: req.query.pageSize ?? req.query.page_size,
            cursor: req.query.cursor,
            snapshotRevision: req.query.snapshotRevision ?? req.query.snapshot_revision
        });
        const scope = await resolvePaymentFiscalScope(req);
        const result = await listUnresolvedPaymentOrders({
            user: req.user,
            ...scope,
            ...pagination
        });
        return res.status(200).json({ success: true, ...projectUnresolvedOrdersForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.get('/checkbox-sales-report', requireAction('payments.view'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const result = await loadCheckboxSalesReport({
            user: req.user,
            ...scope,
            dateFrom: req.query.dateFrom || req.query.date_from || null,
            dateTo: req.query.dateTo || req.query.date_to || null,
            shiftId: req.query.shiftId || req.query.shift_id || null,
            cashierUserId: req.query.cashierUserId || req.query.cashier_user_id || null,
            page: req.query.page || 1,
            pageSize: req.query.pageSize || req.query.page_size || 50
        });
        return res.status(200).json({ success: true, ...projectSalesReportForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.get('/operational-health', requireAction('fiscal.audit.view'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const result = await loadOperationalHealth({
            user: req.user,
            ...scope
        });
        return res.status(200).json({ success: true, ...projectOperationalHealthForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.get('/incidents', requireAction('fiscal.audit.view'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const result = await listOperationalIncidents({
            user: req.user,
            ...scope,
            status: req.query.status || 'open'
        });
        return res.status(200).json({ success: true, ...projectIncidentsForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/incidents/:incidentId/acknowledge', requireAction('fiscal.incident.manage'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const result = await updateOperationalIncidentStatus({
            user: req.user,
            incidentId: req.params.incidentId,
            status: 'acknowledged',
            reason: req.body?.reason || null,
            ...scope
        });
        return res.status(200).json({ success: true, ...projectIncidentsForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/incidents/:incidentId/resolve', requireAction('fiscal.incident.manage'), async (req, res) => {
    try {
        const scope = await resolvePaymentFiscalScope(req);
        const result = await updateOperationalIncidentStatus({
            user: req.user,
            incidentId: req.params.incidentId,
            status: 'resolved',
            reason: req.body?.reason || null,
            ...scope
        });
        return res.status(200).json({ success: true, ...projectIncidentsForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/phase1-drain', requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await requestSharedTestDrain({ user: req.user, shiftId: req.params.shiftId,
            routeOptionId: req.get('X-Fiscal-Route-Option'), body: req.body || {}, idempotencyKey: idempotencyKeyFromRequest(req) });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = readinessErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/test-drains/:drainId/resume', requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await requestSharedTestResume({ user: req.user, drainId: req.params.drainId,
            routeOptionId: req.get('X-Fiscal-Route-Option'), body: req.body, idempotencyKey: idempotencyKeyFromRequest(req) });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = readinessErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/phase1-close', requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await requestPhase1ShiftClose({
            user: req.user,
            routeOptionId: req.get('X-Fiscal-Route-Option'),
            shiftId: req.params.shiftId,
            idempotencyKey: idempotencyKeyFromRequest(req),
            body: req.body || {}
        });
        return res.status(202).json({ success: true, ...projectPhase1CloseResultForViewer(req.user, result) });
    } catch (error) {
        const response = projectReadinessErrorForViewer(req.user, readinessErrorResponse(error));
        return res.status(response.status).json(response.body);
    }
});

router.post('/fiscal-bindings/:bindingId/action-pin', requireFiscalActionPinAccess, async (req, res) => {
    try {
        const result = await enrollFiscalActionPin({
            user: req.user,
            bindingId: req.params.bindingId,
            body: req.body || {},
            routeOptionId: routeOptionIdFromRequest(req),
            businessContext: req.body?.businessContext
                ?? req.body?.business_context
                ?? req.query?.businessContext
                ?? req.query?.business_context
                ?? null
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/fiscal-bindings/:bindingId/action-pin/check', async (req, res) => {
    try {
        const result = await verifyOwnFiscalActionPin({ user: req.user, bindingId: req.params.bindingId, body: req.body || {}, routeOptionId: routeOptionIdFromRequest(req), businessContext: req.body?.businessContext ?? req.body?.business_context ?? req.query?.businessContext ?? req.query?.business_context ?? null });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/service-in', requireCashierProEnabled, requireAction('fiscal.service_in'), async (req, res) => {
    try {
        const result = await createServiceIn({
            user: req.user,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(result.replayed ? 200 : 201).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/service-out', requireServiceOutReadAccess, async (req, res) => {
    try {
        const result = await listServiceOutRequests({
            user: req.user,
            businessContext: req.query.businessContext || req.query.business_context,
            routeOptionId: routeOptionIdFromRequest(req),
            requireServiceOutRuntimeEnabled: true
        });
        return res.status(200).json({ success: true, ...projectServiceOutResultForViewer(req.user, result) });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/service-out/recovery', requireServiceOutReadAccess, async (req, res) => {
    try {
        const result = await recoverServiceOutRequest({
            user: req.user,
            idempotencyKey: idempotencyKeyFromRequest(req) || req.query.idempotencyKey || req.query.idempotency_key
        });
        return res.status(200).json({ success: true, ...projectServiceOutResultForViewer(req.user, result) });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/service-out/:operationId', requireServiceOutReadAccess, async (req, res) => {
    try {
        const result = await getServiceOutRequest({
            user: req.user,
            operationId: req.params.operationId,
            requireServiceOutRuntimeEnabled: true
        });
        return res.status(200).json({ success: true, ...projectServiceOutResultForViewer(req.user, result) });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/service-out/:operationId/cancel', requireAction('fiscal.service_out.request'), async (req, res) => {
    try {
        const result = await cancelServiceOutRequest({
            user: req.user,
            operationId: req.params.operationId,
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(200).json({ success: true, ...projectServiceOutResultForViewer(req.user, result) });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/service-out', requireServiceOutMutationEnabled, requireAction('fiscal.service_out.request'), async (req, res) => {
    try {
        const result = await createServiceOutRequest({
            user: req.user,
            body: serviceOutBodyFromRequest(req),
            idempotencyKey: idempotencyKeyFromRequest(req),
            requireServiceOutRuntimeEnabled: true
        });
        return res.status(result.replayed ? 200 : 201).json({ success: true, ...projectServiceOutResultForViewer(req.user, result) });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/service-out/:operationId/approve', requireServiceOutMutationEnabled, requireAction('fiscal.service_out.approve'), async (req, res) => {
    try {
        const result = await approveServiceOut({
            user: req.user,
            operationId: req.params.operationId,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req),
            requireServiceOutRuntimeEnabled: true
        });
        return res.status(200).json({ success: true, ...projectServiceOutResultForViewer(req.user, result) });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/orders/:orderId/refund', requireCashierProEnabled, requireAction('fiscal.refund'), async (req, res) => {
    try {
        const result = await createFullRefund({
            user: req.user,
            orderId: req.params.orderId,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(result.replayed ? 200 : 201).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/reconcile', requireCashierProEnabled, requireAction('fiscal.reconcile'), async (req, res) => {
    try {
        const result = await createReconciliationRevision({
            user: req.user,
            shiftId: req.params.shiftId,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(201).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/x-report', requireCashierProOrParkDarTestXzEnabled, requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await createXReport({
            user: req.user,
            shiftId: req.params.shiftId,
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(result.replayed ? 200 : 202).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/shifts/:shiftId/x-report', requireCashierProOrParkDarTestXzEnabled, requireAction('fiscal.audit.view'), async (req, res) => {
    try {
        const result = await getXReportStatus({
            user: req.user,
            shiftId: req.params.shiftId,
            refresh: String(req.query.refresh || '').trim().toLowerCase() === 'true'
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/shifts/:shiftId/x-report/text', requireCashierProOrParkDarTestXzEnabled, requireAction('fiscal.audit.view'), async (req, res) => {
    try {
        const result = await getXReportText({
            user: req.user,
            shiftId: req.params.shiftId
        });
        res.set('Content-Type', result.contentType);
        res.set('Cache-Control', 'no-store');
        return res.status(200).send(result.body);
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/shifts/:shiftId/z-report/text', requireCashierProOrParkDarTestXzEnabled, requireAction('fiscal.audit.view'), async (req, res) => {
    try {
        const result = await getZReportText({
            user: req.user,
            shiftId: req.params.shiftId
        });
        res.set('Content-Type', result.contentType);
        res.set('Cache-Control', 'no-store');
        return res.status(200).send(result.body);
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/close', requireCashierProEnabled, requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await closeShift({
            user: req.user,
            shiftId: req.params.shiftId,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/auto-close', requireCashierProEnabled, requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await autoCloseShift({
            user: req.user,
            shiftId: req.params.shiftId,
            body: req.body || {},
            idempotencyKey: idempotencyKeyFromRequest(req)
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.post('/shifts/:shiftId/opening-cash', requireAction('fiscal.shift.close'), async (req, res) => {
    try {
        const result = await recordOpeningCash({
            user: req.user,
            shiftId: req.params.shiftId,
            body: req.body || {}
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.get('/shifts/:shiftId/report', requireCashierProOrParkDarTestXzEnabled, requireAction('fiscal.audit.view'), async (req, res) => {
    try {
        const result = await getOperationalReport({
            user: req.user,
            shiftId: req.params.shiftId
        });
        return res.status(200).json({ success: true, ...result });
    } catch (error) {
        const response = cashierOperationsErrorResponse(error);
        return res.status(response.status).json(response.body);
    }
});

router.__cashierProjectionTest = Object.freeze({
    projectReadinessForViewer,
    projectPilotRegisterStateForViewer,
    projectPaymentOrderDetailsForViewer,
    projectPaymentMutationResultForViewer,
    projectUnresolvedOrdersForViewer,
    projectSalesReportForViewer,
    projectIncidentsForViewer,
    projectOperationalHealthForViewer,
    projectPhase1CloseResultForViewer,
    projectReadinessErrorForViewer
});
router.__cashierProGateTest = Object.freeze({
    assertParkDarTestXzScope,
    booleanText
});

module.exports = router;
