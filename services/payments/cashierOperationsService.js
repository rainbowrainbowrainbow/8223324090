'use strict';
const { TestDrainError, lockFiscalRegister, assertRegisterAccepting } = require('./testDrainGate');

const crypto = require('node:crypto');
const { pool } = require('../../db');
const { canUseAction } = require('../../middleware/auth');
const { canAccessBusinessContext } = require('../businessContext');
const { publishInTransaction } = require('../eventBus');
const {
    FiscalAccessError,
    assertFiscalCashierBindingCapability,
    authorizeFiscalAction,
    authorizeFiscalActorAction,
    loadFiscalCashierBinding,
    normalizeCapabilityScope
} = require('./fiscalAccess');
const {
    FiscalApprovalError,
    approveFiscalAction,
    consumeFiscalApprovalInTransaction,
    createActionPinHash,
    evaluatePinChallenge
} = require('./fiscalApprovals');
const { toPostgresBigint } = require('./money');
const {
    isCashierProEnabled,
    isParkDarTestServiceOutEnabled,
    isCheckboxIntegrationEnabled,
    loadCheckboxRuntimeConfig
} = require('../checkbox/config');
const { createProviderFromConfig, safeCheckboxArtifactUrl } = require('../checkbox/provider');
const { countFiscalShiftCloseBlockers } = require('./shiftCloseBlockers');
const { loadStoppedShiftClose, requeueStoppedShiftClose } = require('./shiftCloseRetry');
const {
    hasShiftStoppedTakingSales,
    isShiftCloseReminderDue,
    isShiftFromPreviousDay,
    saleMayFinishInPreviousDayShift
} = require('./shiftDay');
const { ShiftCashError, cashMinor, projectCashCount, recordedOpeningCashMinor } = require('./shiftCash');
const { buildFiscalConfigurationSnapshot } = require('./paymentReadinessService');
const { resolveFiscalSaleRoute } = require('./fiscalSaleRouteService');

const OPEN_SHIFT_STATUSES = Object.freeze(['opening', 'open']);
const UNRESOLVED_SHIFT_LIFECYCLE_STAGES = Object.freeze(['CREATED', 'OPENING', 'OPENED', 'CLOSING']);
const CLOSE_BLOCKER_STATUSES = Object.freeze(['pending', 'unknown', 'validating', 'ready_to_send', 'sending', 'failed', 'blocked']);
const AUTO_CLOSE_FLAG = 'EVENTGENIX_FISCAL_AUTO_CLOSE_ENABLED';
const PARK_DAR_TEST_SERVICE_OUT_ROUTES = Object.freeze(new Set(['park_test', 'dar_test']));
const SERVICE_OUT_OPEN_STATUSES = Object.freeze(['blocked', 'pending', 'validating', 'ready_to_send', 'sending', 'failed', 'unknown']);
const SERVICE_OUT_PROVIDER_MUTATION_STAGES = Object.freeze(new Set(['service_submit', 'service_lookup', 'complete']));

class CashierOperationsError extends Error {
    constructor(code, message, { status = 400, details = {} } = {}) {
        super(message || code);
        this.name = 'CashierOperationsError';
        this.code = code;
        this.status = status;
        this.details = details;
    }
}

function normalizePositiveId(value, code = 'invalid_id') {
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric <= 0) {
        throw new CashierOperationsError(code, 'A positive integer id is required');
    }
    return numeric;
}

function amountMinor(value, code = 'invalid_amount') {
    const minor = toPostgresBigint(value, { allowZero: false });
    if (minor <= 0n) {
        throw new CashierOperationsError(code, 'Amount must be positive');
    }
    return minor;
}

function nullableAmountMinor(value) {
    if (value === undefined || value === null || value === '') return null;
    return BigInt(toPostgresBigint(value, { allowZero: true }));
}

function normalizeBoolean(value) {
    if (value === true || value === false) return value;
    const text = String(value ?? '').trim().toLowerCase();
    if (text === 'true') return true;
    if (text === 'false') return false;
    return null;
}

function safeJsonObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function stableJson(value) {
    if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

function fingerprint(value) {
    return crypto.createHash('sha256').update(stableJson(value)).digest('hex');
}

function normalizeOptionalPositiveId(value, code = 'invalid_id') {
    if (value == null || value === '') return null;
    return normalizePositiveId(value, code);
}

function assertCompleteFiscalCredentialRefs(mapping = {}, binding = {}) {
    const registerCredentialRef = String(mapping?.provider_license_ref ?? '').trim() || null;
    const cashierCredentialRef = String(binding?.provider_cashier_login_ref ?? '').trim() || null;
    const missing = [];
    if (!registerCredentialRef) missing.push('register_credential_ref');
    if (!cashierCredentialRef) missing.push('cashier_credential_ref');
    if (missing.length) {
        throw new CashierOperationsError(
            'fiscal_provider_context_incomplete',
            'Checkbox provider configuration is incomplete',
            { status: 409, details: { missing } }
        );
    }
    return { registerCredentialRef, cashierCredentialRef };
}

function requireReason(value, code = 'reason_required') {
    const text = String(value || '').trim();
    if (!text) throw new CashierOperationsError(code, 'Reason is required');
    return text.slice(0, 1000);
}

function assertFinalConfirmation(body, expectedText, code = 'final_confirmation_required') {
    const value = String(body?.finalConfirmation || body?.final_confirmation || '').trim();
    if (value !== expectedText) {
        throw new CashierOperationsError(code, 'Final confirmation text does not match');
    }
}

function assertBindingAllowsAction(binding, action) {
    const scope = normalizeCapabilityScope(binding?.capability_scope ?? binding?.capabilityScope);
    if (!scope.includes(action)) {
        throw new FiscalAccessError('fiscal_binding_capability_denied', 'Fiscal cashier binding does not allow the requested capability', { action });
    }
}

function requireBusinessContextAccess(user, crmProfileKey, action) {
    const businessContext = String(crmProfileKey || '').trim().toLowerCase();
    if (!user?.id) {
        throw new FiscalAccessError('fiscal_authentication_required', 'Authenticated user is required');
    }
    if (!canUseAction(user, action)) {
        throw new FiscalAccessError('fiscal_capability_denied', 'User lacks the required payment/fiscal capability', { action });
    }
    if (!/^[a-z0-9_]+$/.test(businessContext) || !canAccessBusinessContext(user, businessContext)) {
        throw new FiscalAccessError('fiscal_business_context_denied', 'User cannot access the requested CRM profile', {
            crmProfileKey: businessContext
        });
    }
    return businessContext;
}

function assertTestPinRouteScope(route = {}) {
    const mapping = route.mapping || {};
    if (route.mode !== 'test' || route.expectedIsTest !== true || route.sharedTestRegister !== true || mapping.route_status !== 'active' || mapping.route_feature_enabled !== true || mapping.fiscal_register_status !== 'active' || mapping.feature_enabled !== true || String(mapping.provider || '').trim() !== 'checkbox' || !String(mapping.shared_register_group || '').trim()) {
        throw new CashierOperationsError('fiscal_test_pin_scope_invalid', 'Test PIN management is available only for server-verified shared test registers', { status: 403 });
    }
    return true;
}

function serviceOutRouteInput(body = {}) {
    const routeOptionId = String(body.routeOptionId ?? body.route_option_id ?? '').trim().toLowerCase();
    const businessContext = String(body.businessContext ?? body.business_context ?? '').trim().toLowerCase();
    return {
        routeOptionId,
        businessContext,
        provided: Boolean(routeOptionId || businessContext)
    };
}

function assertExplicitServiceOutScopeMatchesRoute(body = {}, route = {}) {
    const mapping = route.mapping || {};
    const checks = [
        ['fiscalProfileId', 'fiscal_profile_id', mapping.fiscal_profile_id, 'fiscal_profile_required'],
        ['fiscalLocationId', 'fiscal_location_id', mapping.fiscal_location_id, 'fiscal_location_required'],
        ['fiscalRegisterId', 'fiscal_register_id', mapping.fiscal_register_id, 'fiscal_register_required']
    ];
    for (const [camelKey, snakeKey, expected, code] of checks) {
        const value = body[camelKey] ?? body[snakeKey];
        const actual = normalizeOptionalPositiveId(value, code);
        if (actual != null && Number(actual) !== Number(expected)) {
            throw new CashierOperationsError('service_out_route_scope_mismatch', 'Service-out scope does not match the selected fiscal route', { status: 409 });
        }
    }
    const providedCrmProfileKey = String(body.crmProfileKey ?? body.crm_profile_key ?? '').trim().toLowerCase();
    if (providedCrmProfileKey
        && providedCrmProfileKey !== String(mapping.crm_profile_key || '').trim().toLowerCase()
        && providedCrmProfileKey !== String(route.businessContext || '').trim().toLowerCase()) {
        throw new CashierOperationsError('service_out_route_scope_mismatch', 'Service-out CRM profile does not match the selected fiscal route', { status: 409 });
    }
}

function assertParkDarTestServiceOutRoute(route = {}) {
    const mapping = route.mapping || {};
    if (
        !PARK_DAR_TEST_SERVICE_OUT_ROUTES.has(String(route.routeOptionId || '').trim())
        || !['event_genix', 'dar'].includes(String(route.businessContext || '').trim())
        || route.mode !== 'test'
        || route.expectedIsTest !== true
        || route.sharedTestRegister !== true
        || mapping.route_status !== 'active'
        || mapping.route_feature_enabled !== true
        || mapping.fiscal_register_status !== 'active'
        || mapping.feature_enabled !== true
        || String(mapping.provider || '').trim() !== 'checkbox'
        || !String(mapping.shared_register_group || '').trim()
    ) {
        throw new CashierOperationsError(
            'park_dar_test_service_out_scope_invalid',
            'Narrow service-out test gate requires the exact PARK/DAR test Checkbox route',
            { status: 403 }
        );
    }
}

function assertServiceOutMutationRuntimeEnabled({ env = process.env, route = null, operation = null } = {}) {
    if (isCashierProEnabled(env)) return;
    if (!isParkDarTestServiceOutEnabled(env)) {
        throw new CashierOperationsError('cashier_pro_disabled', 'Cashier PRO operations are disabled', { status: 403 });
    }
    if (route) {
        assertParkDarTestServiceOutRoute(route);
        return;
    }
    const snapshot = safeJsonObject(operation?.request_snapshot);
    const providerContext = safeJsonObject(snapshot.provider_context);
    const routeOptionId = String(snapshot.route_option_id || snapshot.routeOptionId || '').trim();
    const businessContext = String(snapshot.business_context || snapshot.businessContext || '').trim();
    const registerMode = String(snapshot.register_mode || snapshot.registerMode || '').trim();
    const expectedIsTest = normalizeBoolean(operation?.expected_is_test ?? providerContext.expected_is_test);
    if (
        !PARK_DAR_TEST_SERVICE_OUT_ROUTES.has(routeOptionId)
        || !['event_genix', 'dar'].includes(businessContext)
        || registerMode !== 'test'
        || snapshot.shared_test_register !== true
        || expectedIsTest !== true
    ) {
        throw new CashierOperationsError(
            'park_dar_test_service_out_scope_invalid',
            'Narrow service-out test gate requires a sealed PARK/DAR test Checkbox operation',
            { status: 403 }
        );
    }
}

async function resolveServiceOutRequestScope(client, {
    user,
    body = {},
    action,
    routeResolver = resolveFiscalSaleRoute
} = {}) {
    const routeInput = serviceOutRouteInput(body);
    if (routeInput.provided) {
        if (!routeInput.routeOptionId || !routeInput.businessContext) {
            throw new CashierOperationsError('fiscal_route_option_required', 'Business context and route option are required', { status: 422 });
        }
        const route = await routeResolver({
            client,
            user,
            routeOptionId: routeInput.routeOptionId,
            businessContext: routeInput.businessContext
        });
        assertExplicitServiceOutScopeMatchesRoute(body, route);
        await authorizeFiscalActorAction(client, {
            user,
            action,
            crmProfileKey: route.businessContext
        });
        const binding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: route.mapping.fiscal_profile_id,
            fiscalRegisterId: route.mapping.fiscal_register_id
        });
        if (Number(binding.fiscal_location_id) !== Number(route.mapping.fiscal_location_id)
            || Number(binding.register_fiscal_location_id) !== Number(route.mapping.fiscal_location_id)) {
            throw new CashierOperationsError('cashier_binding_scope_invalid', 'Selected cashier is not active for this register location', { status: 409 });
        }
        assertBindingAllowsAction(binding, action);
        return {
            fiscalProfileId: Number(route.mapping.fiscal_profile_id),
            fiscalLocationId: Number(route.mapping.fiscal_location_id),
            fiscalRegisterId: Number(route.mapping.fiscal_register_id),
            crmProfileKey: String(route.mapping.crm_profile_key || '').trim(),
            authorizationCrmProfileKey: route.businessContext,
            route,
            binding
        };
    }

    const fiscalProfileId = normalizePositiveId(body.fiscalProfileId || body.fiscal_profile_id, 'fiscal_profile_required');
    const fiscalRegisterId = normalizePositiveId(body.fiscalRegisterId || body.fiscal_register_id, 'fiscal_register_required');
    const fiscalLocationId = normalizePositiveId(body.fiscalLocationId || body.fiscal_location_id, 'fiscal_location_required');
    const crmProfileKey = String(body.crmProfileKey || body.crm_profile_key || '').trim();
    await authorizeFiscalAction(client, {
        user,
        action,
        fiscalProfileId,
        crmProfileKey,
        fiscalLocationId,
        fiscalRegisterId
    });
    return {
        fiscalProfileId,
        fiscalLocationId,
        fiscalRegisterId,
        crmProfileKey,
        authorizationCrmProfileKey: crmProfileKey,
        route: null,
        binding: null
    };
}

function serviceOutSnapshot({ scope, reason, providerRequestUuid, fiscalConfig, requestFingerprint }) {
    const route = scope.route || null;
    return {
        reason,
        provider_request_uuid: providerRequestUuid,
        external_stage: 'auth',
        fiscal_configuration_hash: fiscalConfig.hash,
        provider_context: fiscalConfig.snapshot,
        request_fingerprint: requestFingerprint,
        business_context: route?.businessContext || scope.authorizationCrmProfileKey || scope.crmProfileKey,
        route_option_id: route?.routeOptionId || null,
        register_mode: route?.mode || (fiscalConfig.snapshot.expected_is_test === true ? 'test' : 'production'),
        shared_test_register: route?.sharedTestRegister === true
    };
}

function serviceOutAuthorizationBusiness(operation = {}) {
    const snapshot = safeJsonObject(operation.request_snapshot);
    return String(snapshot.business_context || snapshot.businessContext || operation.crm_profile_key || '').trim().toLowerCase();
}

function serviceOutProviderMutationStarted(operation = {}) {
    const outboxCount = Number(operation.outbox_count || 0);
    const stage = String(operation.external_stage || safeJsonObject(operation.request_snapshot).external_stage || '').trim();
    return outboxCount > 0
        || Boolean(operation.sent_at)
        || Boolean(operation.approval_id)
        || Boolean(operation.approved_by_user_id)
        || SERVICE_OUT_PROVIDER_MUTATION_STAGES.has(stage);
}

function canCancelServiceOutOperation(operation = {}, user = {}) {
    return Number(operation.initiated_by_user_id) === Number(user?.id)
        && operation.operation_type === 'service_out'
        && operation.status === 'blocked'
        && operation.server_approval_status === 'required'
        && serviceOutProviderMutationStarted(operation) === false;
}

function projectServiceOutOperation(operation = {}, { user } = {}) {
    const snapshot = safeJsonObject(operation.request_snapshot);
    const mine = Number(operation.initiated_by_user_id) === Number(user?.id);
    const canApprove = !mine
        && operation.operation_type === 'service_out'
        && operation.status === 'blocked'
        && operation.server_approval_status === 'required'
        && canUseAction(user, 'fiscal.service_out.approve');
    return {
        operationId: Number(operation.id),
        fiscalShiftId: operation.fiscal_shift_id == null ? null : Number(operation.fiscal_shift_id),
        status: operation.status || null,
        serverApprovalStatus: operation.server_approval_status || null,
        approvalRequired: operation.approval_required === true,
        amountMinor: operation.amount_minor == null ? null : String(operation.amount_minor),
        currency: operation.currency || 'UAH',
        reason: String(snapshot.reason || '').trim() || null,
        businessContext: snapshot.business_context || operation.crm_profile_key || null,
        routeOptionId: snapshot.route_option_id || null,
        registerMode: snapshot.register_mode || (operation.expected_is_test === true ? 'test' : 'production'),
        isMine: mine,
        canCancel: canCancelServiceOutOperation(operation, user),
        canApprove,
        requestedByUserId: operation.initiated_by_user_id == null ? null : Number(operation.initiated_by_user_id),
        approvedByUserId: operation.approved_by_user_id == null ? null : Number(operation.approved_by_user_id),
        createdAt: operation.created_at || null,
        sentAt: operation.sent_at || null,
        completedAt: operation.completed_at || null,
        lastErrorCode: operation.last_error_code || null
    };
}

async function loadServiceOutOperationRow(client, { operationId = null, idempotencyKey = null, forUpdate = false } = {}) {
    const byOperation = operationId != null;
    const key = idempotencyKey ? `fiscal_operation:service_out:${String(idempotencyKey || '').trim()}` : null;
    const result = await client.query(
        `SELECT fo.*,
                fp.crm_profile_key,
                fr.fiscal_location_id,
                COALESCE(outbox.outbox_count, 0) AS outbox_count
           FROM fiscal_operations fo
           JOIN fiscal_profiles fp
             ON fp.id = fo.fiscal_profile_id
           JOIN fiscal_registers fr
             ON fr.id = fo.fiscal_register_id
            AND fr.fiscal_profile_id = fo.fiscal_profile_id
           LEFT JOIN LATERAL (
                SELECT COUNT(*)::int AS outbox_count
                  FROM payment_outbox_jobs job
                 WHERE job.fiscal_profile_id = fo.fiscal_profile_id
                   AND job.fiscal_operation_id = fo.id
                   AND job.job_type = 'service_receipt'
           ) outbox ON TRUE
          WHERE fo.operation_type = 'service_out'
            AND ${byOperation ? 'fo.id = $1' : 'fo.idempotency_key = $1'}
          ${forUpdate ? 'FOR UPDATE OF fo' : ''}`,
        [byOperation ? normalizePositiveId(operationId, 'fiscal_operation_required') : key]
    );
    return result.rows[0] || null;
}

async function assertServiceOutOperationAccess(client, { user, operation, action = 'view' } = {}) {
    if (!operation || operation.operation_type !== 'service_out') {
        throw new CashierOperationsError('service_out_not_found', 'Service-out operation not found', { status: 404 });
    }
    const businessContext = serviceOutAuthorizationBusiness(operation);
    const userIsRequester = Number(operation.initiated_by_user_id) === Number(user?.id);
    if (userIsRequester) {
        requireBusinessContextAccess(user, businessContext, 'fiscal.service_out.request');
        const binding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: operation.fiscal_profile_id,
            fiscalRegisterId: operation.fiscal_register_id
        });
        assertBindingAllowsAction(binding, 'fiscal.service_out.request');
        return { role: 'requester', binding };
    }
    if (action !== 'cancel' && canUseAction(user, 'fiscal.service_out.approve')) {
        requireBusinessContextAccess(user, businessContext, 'fiscal.service_out.approve');
        const binding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: operation.fiscal_profile_id,
            fiscalRegisterId: operation.fiscal_register_id
        });
        assertBindingAllowsAction(binding, 'fiscal.service_out.approve');
        return { role: 'approver', binding };
    }
    throw new FiscalAccessError('service_out_operation_denied', 'Service-out operation is not available to this user');
}

async function listServiceOutOperationsForRoute(client, { user, businessContext, routeOptionId } = {}) {
    const route = await resolveFiscalSaleRoute({
        client,
        user,
        routeOptionId,
        businessContext
    });
    const canRequest = canUseAction(user, 'fiscal.service_out.request');
    const canApprove = canUseAction(user, 'fiscal.service_out.approve');
    if (!canRequest && !canApprove) {
        throw new FiscalAccessError('fiscal_capability_denied', 'User lacks a service-out capability');
    }
    const binding = await loadFiscalCashierBinding(client, {
        userId: user?.id,
        fiscalProfileId: route.mapping.fiscal_profile_id,
        fiscalRegisterId: route.mapping.fiscal_register_id
    });
    const bindingCapabilities = normalizeCapabilityScope(binding.capability_scope ?? binding.capabilityScope);
    const bindingCanRequest = canRequest && bindingCapabilities.includes('fiscal.service_out.request');
    const bindingCanApprove = canApprove && bindingCapabilities.includes('fiscal.service_out.approve');
    if (!bindingCanRequest && !bindingCanApprove) {
        throw new FiscalAccessError('fiscal_binding_capability_denied', 'Fiscal cashier binding does not allow the requested capability');
    }
    requireBusinessContextAccess(
        user,
        route.businessContext,
        bindingCanRequest ? 'fiscal.service_out.request' : 'fiscal.service_out.approve'
    );
    const result = await client.query(
        `SELECT fo.*,
                fp.crm_profile_key,
                fr.fiscal_location_id,
                COALESCE(outbox.outbox_count, 0) AS outbox_count
           FROM fiscal_operations fo
           JOIN fiscal_profiles fp
             ON fp.id = fo.fiscal_profile_id
           JOIN fiscal_registers fr
             ON fr.id = fo.fiscal_register_id
            AND fr.fiscal_profile_id = fo.fiscal_profile_id
           LEFT JOIN LATERAL (
                SELECT COUNT(*)::int AS outbox_count
                  FROM payment_outbox_jobs job
                 WHERE job.fiscal_profile_id = fo.fiscal_profile_id
                   AND job.fiscal_operation_id = fo.id
                   AND job.job_type = 'service_receipt'
           ) outbox ON TRUE
          WHERE fo.operation_type = 'service_out'
            AND fo.fiscal_profile_id = $1
            AND fo.fiscal_register_id = $2
            AND fo.status = ANY($3::text[])
            AND fo.request_snapshot->>'route_option_id' = $4
            AND fo.request_snapshot->>'business_context' = $5
            AND (
                ($6::boolean = TRUE AND fo.initiated_by_user_id = $8)
                OR ($7::boolean = TRUE AND fo.initiated_by_user_id IS DISTINCT FROM $8)
            )
          ORDER BY fo.created_at DESC, fo.id DESC
          LIMIT 50`,
        [
            route.mapping.fiscal_profile_id,
            route.mapping.fiscal_register_id,
            SERVICE_OUT_OPEN_STATUSES,
            route.routeOptionId,
            route.businessContext,
            bindingCanRequest,
            bindingCanApprove,
            user?.id || null
        ]
    );
    return {
        businessContext: route.businessContext,
        routeOptionId: route.routeOptionId,
        route,
        operations: result.rows.map(operation => projectServiceOutOperation(operation, { user }))
    };
}

function integrationOwnerMatchesUser(metadata = {}, user = {}) {
    const ownerUserId = Number(metadata?.integration_owner);
    const userId = Number(user?.id);
    return Number.isSafeInteger(ownerUserId)
        && ownerUserId > 0
        && Number.isSafeInteger(userId)
        && userId === ownerUserId;
}

function resolvePhase1CloseAvailability({
    user,
    binding,
    registerMetadata = {},
    shift = null,
    stoppedClose = null,
    blockerCount = 0,
    checkboxIntegrationEnabled = false,
    registerFeatureEnabled = false,
    runtimeConfigResolvable = false
} = {}) {
    const ownerConfigured = Number.isSafeInteger(Number(registerMetadata?.integration_owner))
        && Number(registerMetadata.integration_owner) > 0;
    const ownerMatches = integrationOwnerMatchesUser(registerMetadata, user);
    const canonicalCapability = canUseAction(user, 'fiscal.shift.close');
    const bindingCapability = normalizeCapabilityScope(binding?.capability_scope ?? binding?.capabilityScope)
        .includes('fiscal.shift.close');
    const visible = ownerMatches && canonicalCapability;
    let reasonCode = 'ready';
    if (!ownerConfigured) reasonCode = 'integration_owner_missing';
    else if (!ownerMatches) reasonCode = 'integration_owner_only';
    else if (!canonicalCapability) reasonCode = 'capability_denied';
    else if (!bindingCapability) reasonCode = 'binding_capability_denied';
    else if (!checkboxIntegrationEnabled) reasonCode = 'global_integration_disabled';
    else if (!registerFeatureEnabled) reasonCode = 'register_disabled';
    else if (!runtimeConfigResolvable) reasonCode = 'credentials_missing';
    else if (!shift) reasonCode = 'no_open_shift';
    else if (shift.status === 'opening' || ['CREATED', 'OPENING'].includes(shift.lifecycle_stage)) reasonCode = 'shift_opening';
    else if (stoppedClose) reasonCode = 'shift_close_failed';
    else if (shift.status === 'closing' || shift.lifecycle_stage === 'CLOSING') reasonCode = 'shift_closing';
    else if (shift.status !== 'open' || shift.lifecycle_stage !== 'OPENED' || !shift.provider_shift_id) reasonCode = 'shift_not_provider_open';
    else if (Number(blockerCount || 0) > 0) reasonCode = 'unresolved_operations';
    const shiftId = Number.isSafeInteger(Number(shift?.id)) && Number(shift.id) > 0 ? Number(shift.id) : null;
    const lifecycleStatus = String(shift?.lifecycle_stage || shift?.status || '').trim().toUpperCase();
    return {
        visible,
        allowed: visible && reasonCode === 'ready',
        retryAvailable: visible && reasonCode === 'shift_close_failed',
        closeErrorCode: stoppedClose?.errorCode || null,
        reasonCode,
        shiftId,
        status: ['CREATED', 'OPENING', 'OPENED', 'CLOSING', 'CLOSED'].includes(lifecycleStatus)
            ? lifecycleStatus
            : null
    };
}

function applyPhase1CloseReadiness(phase1Close = {}, readiness = {}) {
    const state = {
        visible: phase1Close.visible === true,
        allowed: phase1Close.allowed === true,
        retryAvailable: phase1Close.retryAvailable === true,
        closeErrorCode: phase1Close.closeErrorCode ? String(phase1Close.closeErrorCode).slice(0, 120) : null,
        reasonCode: String(phase1Close.reasonCode || 'not_available'),
        shiftId: Number.isSafeInteger(Number(phase1Close.shiftId)) && Number(phase1Close.shiftId) > 0
            ? Number(phase1Close.shiftId)
            : null,
        status: ['CREATED', 'OPENING', 'OPENED', 'CLOSING', 'CLOSED'].includes(String(phase1Close.status || '').trim().toUpperCase())
            ? String(phase1Close.status).trim().toUpperCase()
            : null
    };
    const requiresPaymentDrain = readiness.paymentAcceptanceEnabled === true
        && phase1Close.testDrainActive !== true
        && phase1Close.salesStopped !== true;
    if (state.retryAvailable && requiresPaymentDrain) {
        return { ...state, retryAvailable: false, reasonCode: 'phase1_close_requires_payment_drain' };
    }
    if (!state.visible || !state.allowed) return state;
    if (readiness.checkboxIntegrationEnabled !== true) {
        return { ...state, allowed: false, reasonCode: 'global_integration_disabled' };
    }
    if (requiresPaymentDrain) {
        return { ...state, allowed: false, reasonCode: 'phase1_close_requires_payment_drain' };
    }
    if (readiness.providerReady !== true) {
        const code = String(readiness.readinessCode || '').trim();
        const allowedCodes = new Set([
            'provider_unavailable',
            'readiness_missing',
            'readiness_stale',
            'checkbox_cashier_identity_mismatch',
            'checkbox_organization_identity_mismatch',
            'checkbox_register_identity_mismatch',
            'checkbox_signature_unavailable',
            'checkbox_certificate_unavailable',
            'shift_opening',
            'shift_closing',
            'local_shift_requires_reconciliation'
        ]);
        return { ...state, allowed: false, reasonCode: allowedCodes.has(code) ? code : 'provider_not_ready' };
    }
    if (readiness.shiftState !== 'open') {
        return { ...state, allowed: false, reasonCode: 'provider_shift_not_open' };
    }
    return state;
}

async function withTransaction(callback) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function loadOpenShift(client, { fiscalProfileId, fiscalRegisterId }) {
    const result = await client.query(
        `SELECT fs.*, fr.fiscal_location_id, fr.register_alias, fp.crm_profile_key,
                open_operation.status AS open_operation_status,
                open_operation.provider_cashier_id AS open_provider_cashier_id,
                open_operation.cashier_credential_ref AS open_cashier_credential_ref,
                open_operation.request_snapshot AS open_operation_request_snapshot,
                open_job.status AS open_job_status
           FROM fiscal_shifts fs
           JOIN fiscal_registers fr
             ON fr.id = fs.fiscal_register_id
            AND fr.fiscal_profile_id = fs.fiscal_profile_id
           JOIN fiscal_profiles fp
             ON fp.id = fs.fiscal_profile_id
           LEFT JOIN fiscal_operations open_operation
             ON open_operation.id = fs.open_operation_id
            AND open_operation.fiscal_profile_id = fs.fiscal_profile_id
            AND open_operation.fiscal_register_id = fs.fiscal_register_id
            AND open_operation.fiscal_shift_id = fs.id
            AND open_operation.operation_type = 'shift_open'
           LEFT JOIN LATERAL (
                SELECT job.status
                  FROM payment_outbox_jobs job
                 WHERE job.fiscal_profile_id = fs.fiscal_profile_id
                   AND job.fiscal_operation_id = open_operation.id
                   AND job.job_type = 'shift_open'
                 ORDER BY job.id DESC
                 LIMIT 1
           ) open_job ON TRUE
          WHERE fs.fiscal_profile_id = $1
            AND fs.fiscal_register_id = $2
            AND (
                fs.status = ANY($3::text[])
                OR fs.lifecycle_stage = ANY($4::text[])
            )
          ORDER BY fs.opened_at DESC NULLS LAST, fs.id DESC
          FOR UPDATE OF fs`,
        [fiscalProfileId, fiscalRegisterId, OPEN_SHIFT_STATUSES, UNRESOLVED_SHIFT_LIFECYCLE_STAGES]
    );
    if (result.rows.length > 1) {
        throw new CashierOperationsError('ambiguous_open_shift', 'More than one open shift found for register', { status: 409 });
    }
    return result.rows[0] || null;
}

async function assertOpenShift(client, { fiscalProfileId, fiscalRegisterId }) {
    await assertRegisterAccepting(client, fiscalProfileId, fiscalRegisterId);
    const shift = await loadOpenShift(client, { fiscalProfileId, fiscalRegisterId });
    if (!shift) {
        throw new CashierOperationsError('shift_not_open', 'Fiscal shift must be open for this operation', { status: 409 });
    }
    return shift;
}

function assertOpenShiftCashierBinding(shift, binding) {
    const openSnapshot = shift.open_operation_request_snapshot || {};
    const openBindingId = Number(openSnapshot.cashier_binding_id);
    const expectedCredentialRef = String(binding.provider_cashier_login_ref || '').trim();
    const openCredentialRef = String(shift.open_cashier_credential_ref || '').trim();
    const expectedProviderCashierId = String(binding.provider_cashier_id || '').trim();
    const openProviderCashierId = String(shift.open_provider_cashier_id || '').trim();
    const bindingIdMismatch = Number.isSafeInteger(openBindingId)
        && openBindingId > 0
        && openBindingId !== Number(binding.id);
    const providerCashierMismatch = (expectedProviderCashierId || openProviderCashierId)
        && expectedProviderCashierId !== openProviderCashierId;
    if (!openCredentialRef
        || openCredentialRef !== expectedCredentialRef
        || providerCashierMismatch
        || bindingIdMismatch) {
        throw new CashierOperationsError(
            'open_shift_cashier_binding_mismatch',
            'Open fiscal shift belongs to a different cashier binding',
            { status: 409 }
        );
    }
}

async function assertCashAvailableForServiceOut(client, shift, amount) {
    const available = BigInt((await buildCloseChecklist(client, shift)).cashExpectedMinor);
    if (BigInt(amount) > available) {
        throw new CashierOperationsError('service_out_exceeds_cash_balance', 'Service-out amount exceeds the cash balance of the open shift', {
            status: 409,
            details: { availableMinor: (available > 0n ? available : 0n).toString(), requestedMinor: String(amount) }
        });
    }
}

async function insertAudit(client, {
    fiscalProfileId,
    actorUserId,
    eventType,
    entityTable,
    entityId,
    idempotencyKey,
    beforeSnapshot = {},
    afterSnapshot = {}
}) {
    await client.query(
        `INSERT INTO fiscal_audit_events (
             fiscal_profile_id, actor_user_id, event_type, entity_table, entity_id,
             idempotency_key, before_snapshot, after_snapshot
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
        [
            fiscalProfileId,
            actorUserId || null,
            eventType,
            entityTable,
            String(entityId),
            idempotencyKey,
            JSON.stringify(beforeSnapshot || {}),
            JSON.stringify(afterSnapshot || {})
        ]
    );
}

async function insertOutboxJob(client, {
    fiscalProfileId,
    fiscalOperationId,
    paymentOrderId = null,
    jobType,
    idempotencyKey,
    priority = 100,
    payload = {}
}) {
    const result = await client.query(
        `INSERT INTO payment_outbox_jobs (
             fiscal_profile_id, fiscal_operation_id, payment_order_id, job_type,
             status, idempotency_key, priority, payload
         )
         VALUES ($1, $2, $3, $4, 'queued', $5, $6, $7::jsonb)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [fiscalProfileId, fiscalOperationId, paymentOrderId, jobType, idempotencyKey, priority, JSON.stringify(payload || {})]
    );
    return result.rows[0] || null;
}

async function loadImmutableProviderConfiguration(client, {
    user,
    fiscalProfileId,
    fiscalLocationId,
    fiscalRegisterId,
    crmProfileKey,
    env = process.env
}) {
    if (!isCheckboxIntegrationEnabled(env)) {
        throw new CashierOperationsError(
            'checkbox_integration_disabled',
            'Checkbox integration is disabled',
            { status: 503 }
        );
    }
    const result = await client.query(
        `SELECT
             fp.id AS fiscal_profile_id,
             fp.crm_profile_key,
             fp.legal_entity_key,
             fp.provider_organization_id,
             fl.id AS fiscal_location_id,
             fl.provider_outlet_id,
             fr.id AS fiscal_register_id,
             fr.register_alias,
             fr.provider,
             fr.provider_register_id,
             fr.provider_license_ref,
             fr.feature_enabled,
             COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test,
             binding.id AS fiscal_cashier_binding_id,
             binding.provider_cashier_id,
             binding.provider_cashier_login_ref
           FROM fiscal_profiles fp
           JOIN fiscal_locations fl
             ON fl.fiscal_profile_id = fp.id
            AND fl.crm_profile_key = fp.crm_profile_key
            AND fl.status = 'active'
           JOIN fiscal_registers fr
             ON fr.fiscal_profile_id = fp.id
            AND fr.fiscal_location_id = fl.id
            AND fr.crm_profile_key = fp.crm_profile_key
            AND fr.status = 'active'
           JOIN fiscal_cashier_bindings binding
             ON binding.fiscal_profile_id = fp.id
            AND binding.fiscal_location_id = fl.id
            AND binding.fiscal_register_id = fr.id
            AND binding.user_id = $5
            AND binding.status = 'active'
          WHERE fp.id = $1
            AND fl.id = $2
            AND fr.id = $3
            AND fp.crm_profile_key = $4
            AND fp.status = 'active'
          FOR SHARE OF fp, fl, fr, binding`,
        [
            normalizePositiveId(fiscalProfileId, 'fiscal_profile_required'),
            normalizePositiveId(fiscalLocationId, 'fiscal_location_required'),
            normalizePositiveId(fiscalRegisterId, 'fiscal_register_required'),
            String(crmProfileKey || '').trim(),
            normalizePositiveId(user?.id, 'cashier_user_required')
        ]
    );
    if (result.rows.length !== 1) {
        throw new CashierOperationsError(
            result.rows.length ? 'fiscal_provider_context_ambiguous' : 'fiscal_provider_context_missing',
            'Exact Checkbox provider configuration is unavailable for this fiscal operation',
            { status: 409 }
        );
    }
    const mapping = result.rows[0];
    if (mapping.provider !== 'checkbox' || mapping.feature_enabled !== true) {
        throw new CashierOperationsError(
            mapping.provider !== 'checkbox' ? 'fiscal_provider_not_checkbox' : 'fiscal_register_disabled',
            'The exact Checkbox register is not enabled',
            { status: 409 }
        );
    }
    const missing = [
        ['provider_organization_id', mapping.provider_organization_id],
        ['provider_register_id', mapping.provider_register_id],
        ['provider_cashier_id', mapping.provider_cashier_id],
        ['register_credential_ref', mapping.provider_license_ref],
        ['cashier_credential_ref', mapping.provider_cashier_login_ref]
    ].filter(([, value]) => !String(value || '').trim()).map(([field]) => field);
    const mappingExpectedIsTest = normalizeBoolean(mapping.register_expected_is_test);
    if (mappingExpectedIsTest == null) missing.push('expected_is_test');
    if (missing.length) {
        throw new CashierOperationsError(
            'fiscal_provider_context_incomplete',
            'Checkbox provider configuration is incomplete',
            { status: 409, details: { missing } }
        );
    }
    let runtimeConfig;
    try {
        runtimeConfig = loadCheckboxRuntimeConfig({
            env,
            credentialRef: mapping.provider_cashier_login_ref,
            licenseRef: mapping.provider_license_ref,
            expectedIsTest: mappingExpectedIsTest
        });
    } catch (error) {
        throw new CashierOperationsError(
            'checkbox_runtime_config_unavailable',
            'Checkbox runtime credentials are unavailable',
            { status: 503, details: { code: String(error?.code || 'checkbox_runtime_config_unavailable') } }
        );
    }
    if (runtimeConfig.expectedIsTest !== mappingExpectedIsTest) {
        throw new CashierOperationsError(
            'checkbox_expected_is_test_mismatch',
            'Checkbox runtime and register test-mode expectations do not match',
            { status: 409 }
        );
    }
    const fiscalConfig = buildFiscalConfigurationSnapshot({
        mapping,
        binding: mapping,
        runtimeConfig
    });
    return { mapping, fiscalConfig, runtimeConfig };
}

async function ensureOpenShiftForSale(client, { order, user, fiscalConfig = null }) {
    await assertRegisterAccepting(client, order.fiscal_profile_id, order.fiscal_register_id);
    const fiscalProfileId = normalizePositiveId(order?.fiscal_profile_id, 'fiscal_profile_required');
    const fiscalRegisterId = normalizePositiveId(order?.fiscal_register_id, 'fiscal_register_required');
    const fiscalLocationId = normalizePositiveId(order?.fiscal_location_id, 'fiscal_location_required');
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [fiscalProfileId, fiscalRegisterId]);

    const expectedIsTest = normalizeBoolean(
        fiscalConfig?.snapshot?.expected_is_test
        ?? order?.register_expected_is_test
    );
    const durableRouteOptionId = String(order?.fiscal_sale_route_option_id || '').trim().toLowerCase();
    const durableBusinessContext = String(order?.business_context || '').trim().toLowerCase();
    const snapshotRouteOptionId = String(order?.source_snapshot?.route_option_id || '').trim().toLowerCase();
    const snapshotBusinessContext = String(
        order?.source_snapshot?.business_context
        || order?.source_snapshot?.crm_profile_key
        || ''
    ).trim().toLowerCase();
    let sourceBusinessContext = durableBusinessContext
        || snapshotBusinessContext
        || String(order?.crm_profile_key || '').trim().toLowerCase();
    let sharedTestRegister = expectedIsTest === true
        && order?.source_snapshot?.shared_test_register === true;
    if (durableRouteOptionId) {
        if (!durableBusinessContext
            || (snapshotRouteOptionId && snapshotRouteOptionId !== durableRouteOptionId)
            || (snapshotBusinessContext && snapshotBusinessContext !== durableBusinessContext)) {
            throw new CashierOperationsError(
                'fiscal_sale_route_snapshot_mismatch',
                'Durable fiscal sale route does not match the order snapshot',
                { status: 409 }
            );
        }
        const routeResult = await client.query(
            `SELECT mode, expected_is_test, status, feature_enabled, acceptance_enabled, shared_register_group
               FROM fiscal_sale_routes
              WHERE route_option_id = $1
                AND business_context = $2
                AND fiscal_profile_id = $3
                AND fiscal_register_id = $4
              LIMIT 2`,
            [durableRouteOptionId, durableBusinessContext, fiscalProfileId, fiscalRegisterId]
        );
        if (routeResult.rows.length !== 1) {
            throw new CashierOperationsError(
                'fiscal_sale_route_scope_invalid',
                'Durable fiscal sale route is missing or ambiguous',
                { status: 409 }
            );
        }
        const durableRoute = routeResult.rows[0];
        const routeExpectedIsTest = normalizeBoolean(durableRoute.expected_is_test);
        if (durableRoute.status !== 'active'
            || durableRoute.feature_enabled !== true
            || durableRoute.acceptance_enabled !== true
            || routeExpectedIsTest == null
            || routeExpectedIsTest !== expectedIsTest) {
            throw new CashierOperationsError(
                'fiscal_sale_route_not_ready',
                'Durable fiscal sale route is not ready for mutation',
                { status: 409 }
            );
        }
        sourceBusinessContext = durableBusinessContext;
        sharedTestRegister = durableRoute.mode === 'test'
            && routeExpectedIsTest === true
            && Boolean(String(durableRoute.shared_register_group || '').trim());
        if (order?.source_snapshot?.shared_test_register != null
            && order.source_snapshot.shared_test_register !== sharedTestRegister) {
            throw new CashierOperationsError(
                'fiscal_sale_route_snapshot_mismatch',
                'Shared-register mode does not match the durable fiscal sale route',
                { status: 409 }
            );
        }
    }
    if (sharedTestRegister && !/^[a-z0-9_]+$/.test(sourceBusinessContext)) {
        throw new CashierOperationsError(
            'shared_test_business_context_missing',
            'Shared test register requires an immutable business context',
            { status: 409 }
        );
    }

    const binding = await loadFiscalCashierBinding(client, {
        userId: order.cashier_user_id || user?.id,
        fiscalProfileId,
        fiscalRegisterId,
        bindingId: order.selected_fiscal_cashier_binding_id || null
    });
    if (Number(binding.fiscal_location_id) !== fiscalLocationId
        || Number(binding.register_fiscal_location_id) !== fiscalLocationId) {
        throw new CashierOperationsError(
            'cashier_binding_scope_invalid',
            'Selected cashier is not active for this register location',
            { status: 409 }
        );
    }
    assertFiscalCashierBindingCapability(binding, 'fiscal.shift.open');

    const existing = await loadOpenShift(client, { fiscalProfileId, fiscalRegisterId });
    if (existing) {
        if (sharedTestRegister && String(existing.business_context || '').trim().toLowerCase() !== sourceBusinessContext) {
            throw new CashierOperationsError(
                'shared_test_register_owned_by_other_business',
                'Shared test register is already owned by another business context',
                { status: 409 }
            );
        }
        assertOpenShiftCashierBinding(existing, binding);
        const lifecycleStage = String(existing.lifecycle_stage || '').trim().toUpperCase();
        const shiftStatus = String(existing.status || '').trim().toLowerCase();
        const openJobStatus = String(existing.open_job_status || '').trim().toLowerCase();
        if (lifecycleStage === 'OPENED' && shiftStatus === 'open' && existing.provider_shift_id) {
            if (isShiftFromPreviousDay(existing) && !saleMayFinishInPreviousDayShift(existing, order.created_at)) {
                throw new CashierOperationsError(
                    'shift_from_previous_day',
                    'The open fiscal shift belongs to a previous day; close it before a new sale',
                    { status: 409, details: { fiscalShiftId: Number(existing.id) } }
                );
            }
            return existing;
        }
        if (['CREATED', 'OPENING'].includes(lifecycleStage)
            && ['queued', 'claimed', 'running'].includes(openJobStatus)) {
            return existing;
        }
        throw new CashierOperationsError(
            lifecycleStage === 'CLOSING' ? 'shift_closing' : 'shift_open_recovery_required',
            lifecycleStage === 'CLOSING'
                ? 'Fiscal shift is closing; a new sale cannot start'
                : 'The durable shift-open workflow requires recovery before a new sale can start',
            {
                status: 409,
                details: {
                    fiscalShiftId: Number(existing.id),
                    lifecycleStage: lifecycleStage || null,
                    shiftStatus: shiftStatus || null
                }
            }
        );
    }

    if (sharedTestRegister) {
        const blockers = await client.query(
            `SELECT
                 (SELECT COUNT(*)::int
                    FROM payment_outbox_jobs job
                    LEFT JOIN payment_orders po
                      ON po.id = job.payment_order_id
                     AND po.fiscal_profile_id = job.fiscal_profile_id
                    LEFT JOIN fiscal_operations operation
                      ON operation.id = job.fiscal_operation_id
                     AND operation.fiscal_profile_id = job.fiscal_profile_id
                   WHERE COALESCE(po.fiscal_register_id, operation.fiscal_register_id) = $1
                     AND job.status IN ('queued', 'claimed', 'running', 'failed', 'dead')) AS pending_jobs,
                 (SELECT COUNT(*)::int FROM fiscal_operations
                   WHERE fiscal_register_id = $1 AND status = 'unknown') AS unknown_operations,
                 (SELECT COUNT(*)::int FROM payment_orders
                   WHERE fiscal_register_id = $1
                     AND (payment_status = 'unknown' OR fiscal_status = 'unknown')) AS unknown_orders`,
            [fiscalRegisterId]
        );
        const state = blockers.rows[0] || {};
        if (Number(state.pending_jobs || 0) > 0
            || Number(state.unknown_operations || 0) > 0
            || Number(state.unknown_orders || 0) > 0) {
            throw new CashierOperationsError(
                'shared_test_register_recovery_incomplete',
                'Shared test register cannot switch context while recovery is incomplete',
                { status: 409 }
            );
        }
    }

    const routeScoped = Boolean(
        order?.fiscal_sale_route_option_id
        || order?.source_snapshot?.route_option_id
    );
    if (routeScoped) {
        await authorizeFiscalActorAction(client, {
            user,
            action: 'fiscal.shift.open',
            crmProfileKey: sourceBusinessContext
        });
        if (expectedIsTest === true && !order.source_snapshot?.terminal_session_id && !canUseAction(user, 'fiscal.configure')) {
            const route = await resolveFiscalSaleRoute({ client, user,
                routeOptionId: durableRouteOptionId || snapshotRouteOptionId, businessContext: sourceBusinessContext });
            require('./fiscalSaleRouteService').assertTestCashierAction({ user, route, action: 'fiscal.shift.open', bindingId: binding.id });
        }
    } else {
        await authorizeFiscalAction(client, {
            user,
            action: 'fiscal.shift.open',
            fiscalProfileId,
            crmProfileKey: order.crm_profile_key,
            fiscalLocationId,
            fiscalRegisterId
        });
    }

    const credentialRefs = assertCompleteFiscalCredentialRefs(
        { provider_license_ref: order.provider_license_ref },
        binding
    );
    const fiscalSnapshot = fiscalConfig?.snapshot || {};
    const providerContext = {
        provider_organization_id: order.provider_organization_id || null,
        provider_outlet_id: order.provider_outlet_id || null,
        provider_register_id: order.provider_register_id || null,
        provider_cashier_id: binding.provider_cashier_id || null,
        register_credential_ref: credentialRefs.registerCredentialRef,
        cashier_credential_ref: credentialRefs.cashierCredentialRef,
        expected_is_test: normalizeBoolean(fiscalSnapshot.expected_is_test ?? order.register_expected_is_test),
        fiscal_profile_id: fiscalProfileId,
        fiscal_location_id: fiscalLocationId,
        fiscal_register_id: fiscalRegisterId
    };
    const configurationHash = crypto.createHash('sha256')
        .update(JSON.stringify(Object.keys(providerContext).sort().reduce((acc, key) => {
            acc[key] = providerContext[key];
            return acc;
        }, {})))
        .digest('hex');

    const providerRequestUuid = crypto.randomUUID();
    const shift = await client.query(
        `INSERT INTO fiscal_shifts (
             fiscal_profile_id, fiscal_register_id, provider, status,
             opened_by_user_id, lifecycle_stage, business_context, provider_snapshot
         )
         VALUES ($1, $2, 'checkbox', 'opening', $3, 'CREATED', $4, $5::jsonb)
         RETURNING *`,
        [
            fiscalProfileId,
            fiscalRegisterId,
            user?.id || null,
            sourceBusinessContext || order.crm_profile_key,
            JSON.stringify({ auto_opened_before_sale: true, fiscal_location_id: fiscalLocationId, lifecycle_stage: 'CREATED' })
        ]
    );
    const openOperation = await client.query(
        `INSERT INTO fiscal_operations (
             fiscal_profile_id, fiscal_register_id, fiscal_shift_id, operation_type, status,
             idempotency_key, provider, provider_operation_id, currency, request_snapshot, initiated_by_user_id,
             provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
             register_credential_ref, cashier_credential_ref, expected_is_test, fiscal_configuration_hash, fiscal_location_id, external_stage
         )
         VALUES ($1, $2, $3, 'shift_open', 'pending', $4, 'checkbox', $5, 'UAH', $6::jsonb, $7,
                 $8, $9, $10, $11, $12, $13, $14, $15, $16, 'auth')
         RETURNING *`,
        [
            fiscalProfileId,
            fiscalRegisterId,
            shift.rows[0].id,
            `fiscal_operation:shift_open:${shift.rows[0].id}`,
            providerRequestUuid,
            JSON.stringify({
                provider_request_uuid: providerRequestUuid,
                auto_opened_before_sale: true,
                cashier_binding_id: Number(binding.id),
                external_stage: 'auth',
                fiscal_configuration_hash: configurationHash,
                provider_context: providerContext
            }),
            user?.id || null,
            providerContext.provider_organization_id,
            providerContext.provider_outlet_id,
            providerContext.provider_register_id,
            providerContext.provider_cashier_id,
            providerContext.register_credential_ref,
            providerContext.cashier_credential_ref,
            providerContext.expected_is_test,
            configurationHash,
            fiscalLocationId
        ]
    );
    await client.query(
        `UPDATE fiscal_shifts
            SET open_operation_id = $2,
                updated_at = NOW()
          WHERE id = $1`,
        [shift.rows[0].id, openOperation.rows[0].id]
    );

    await insertOutboxJob(client, {
        fiscalProfileId,
        fiscalOperationId: openOperation.rows[0].id,
        jobType: 'shift_open',
        idempotencyKey: `payment_outbox:shift_open:${shift.rows[0].id}`,
        priority: 10,
        payload: { provider: 'checkbox', provider_request_uuid: providerRequestUuid, fiscal_shift_id: Number(shift.rows[0].id), fiscal_register_id: fiscalRegisterId, external_stage: 'auth' }
    });
    await insertAudit(client, {
        fiscalProfileId,
        actorUserId: user?.id,
        eventType: 'fiscal_shift_auto_opened_before_sale',
        entityTable: 'fiscal_shifts',
        entityId: shift.rows[0].id,
        idempotencyKey: `fiscal_shift_auto_opened_before_sale:${shift.rows[0].id}`,
        afterSnapshot: { fiscal_register_id: fiscalRegisterId, fiscal_operation_id: Number(openOperation.rows[0].id), provider_request_uuid: providerRequestUuid }
    });

    return { ...shift.rows[0], fiscal_location_id: fiscalLocationId, crm_profile_key: order.crm_profile_key };
}

async function countPhase1CloseBlockers(client, { fiscalProfileId, fiscalRegisterId } = {}) {
    return countFiscalShiftCloseBlockers(client, { fiscalProfileId, fiscalRegisterId });
}

async function loadPilotRegisterState({
    user,
    crmProfileKey,
    locationAlias,
    registerAlias,
    authorizationCrmProfileKey = null,
    routeOptionId = null,
    cashierBindingId = null
}) {
    return withTransaction(async client => {
        const checkboxIntegrationEnabled = isCheckboxIntegrationEnabled(process.env);
        const cashierProEnabled = isCashierProEnabled(process.env);
        const mapping = await client.query(
            `SELECT
                 fp.id AS fiscal_profile_id,
                 fp.crm_profile_key,
                 fp.legal_entity_key,
                 fp.legal_entity_name,
                 fl.id AS fiscal_location_id,
                 fl.location_alias,
                 fr.id AS fiscal_register_id,
                 fr.register_alias,
                 fr.display_name AS register_display_name,
                 fr.provider,
                 fr.provider_license_ref,
                 fr.status AS fiscal_register_status,
                 fr.feature_enabled,
                 fr.acceptance_enabled,
                 COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test,
                 fr.metadata AS register_metadata
               FROM fiscal_profiles fp
               JOIN fiscal_locations fl
                 ON fl.fiscal_profile_id = fp.id
                AND fl.crm_profile_key = fp.crm_profile_key
                AND fl.location_alias = $2
                AND fl.status = 'active'
               JOIN fiscal_registers fr
                ON fr.fiscal_profile_id = fp.id
                AND fr.fiscal_location_id = fl.id
                AND fr.crm_profile_key = fp.crm_profile_key
                AND fr.register_alias = $3
                AND fr.status = 'active'
              WHERE fp.crm_profile_key = $1
                AND fp.status = 'active'`,
            [String(crmProfileKey || '').trim(), String(locationAlias || '').trim(), String(registerAlias || '').trim()]
        );
        if (mapping.rows.length !== 1) {
            return {
                checkboxIntegrationEnabled,
                cashierProEnabled,
                mappingExists: false,
                registerFeatureEnabled: false,
                runtimeConfigResolvable: false,
                readinessCode: mapping.rows.length > 1 ? 'mapping_ambiguous' : 'mapping_missing',
                phase1Close: {
                    visible: false,
                    allowed: false,
                    reasonCode: mapping.rows.length > 1 ? 'mapping_ambiguous' : 'mapping_missing',
                    shiftId: null,
                    status: null
                },
                checklist: null
            };
        }
        const row = mapping.rows[0];
        const routedBusinessContext = String(authorizationCrmProfileKey || '').trim().toLowerCase() || null;
        let binding = null;
        if (routedBusinessContext) {
            await authorizeFiscalActorAction(client, {
                user,
                action: 'payments.view',
                crmProfileKey: routedBusinessContext
            });
            const selectedBindingId = cashierBindingId == null ? null : Number(cashierBindingId);
            if (selectedBindingId != null) {
                if (!Number.isSafeInteger(selectedBindingId) || selectedBindingId <= 0) {
                    throw new CashierOperationsError('cashier_binding_id_invalid', 'Cashier binding option is invalid', { status: 422 });
                }
                const selected = await client.query(
                    `SELECT *
                       FROM fiscal_cashier_bindings
                      WHERE id = $1
                        AND fiscal_profile_id = $2
                        AND fiscal_register_id = $3
                        AND provider = 'checkbox'
                        AND status = 'active'
                        AND NULLIF(BTRIM(provider_cashier_login_ref), '') IS NOT NULL
                      LIMIT 2`,
                    [selectedBindingId, row.fiscal_profile_id, row.fiscal_register_id]
                );
                if (selected.rows.length !== 1) {
                    throw new CashierOperationsError('cashier_binding_scope_invalid', 'Selected cashier is not active for this register', { status: 409 });
                }
                binding = selected.rows[0];
                assertFiscalCashierBindingCapability(binding, 'payments.view');
            }
        } else {
            await authorizeFiscalAction(client, {
                user,
                action: 'payments.view',
                fiscalProfileId: row.fiscal_profile_id,
                crmProfileKey: row.crm_profile_key,
                fiscalLocationId: row.fiscal_location_id,
                fiscalRegisterId: row.fiscal_register_id
            });
            binding = await loadFiscalCashierBinding(client, {
                userId: user?.id,
                fiscalProfileId: row.fiscal_profile_id,
                fiscalRegisterId: row.fiscal_register_id
            });
        }
        let runtimeConfigResolvable = false;
        let runtimeConfigErrorCode = null;
        if (checkboxIntegrationEnabled && row.feature_enabled) {
            const registerCredentialRef = String(row.provider_license_ref ?? '').trim();
            const cashierCredentialRef = String(binding?.provider_cashier_login_ref ?? '').trim();
            if (!registerCredentialRef || !cashierCredentialRef) {
                runtimeConfigErrorCode = binding ? 'fiscal_provider_context_incomplete' : 'binding_missing';
            } else {
                try {
                    loadCheckboxRuntimeConfig({
                        env: process.env,
                        credentialRef: cashierCredentialRef,
                        licenseRef: registerCredentialRef,
                        expectedIsTest: row.register_expected_is_test
                    });
                    runtimeConfigResolvable = true;
                } catch (error) {
                    runtimeConfigErrorCode = error.code || 'checkbox_runtime_config_unavailable';
                }
            }
        }
        let readinessCode = 'ready';
        if (!checkboxIntegrationEnabled) readinessCode = 'global_integration_disabled';
        else if (!row.feature_enabled) readinessCode = 'register_disabled';
        else if (!runtimeConfigResolvable) readinessCode = runtimeConfigErrorCode || 'credentials_missing';
        const shiftResult = await client.query(
            `SELECT *
               FROM fiscal_shifts
              WHERE fiscal_profile_id = $1
                AND fiscal_register_id = $2
                AND status IN ('opening', 'open', 'closing', 'closed')
              ORDER BY CASE WHEN status IN ('opening', 'open', 'closing') THEN 0 ELSE 1 END,
                       COALESCE(closed_at, opened_at, created_at) DESC NULLS LAST,
                       id DESC
              LIMIT 1`,
            [row.fiscal_profile_id, row.fiscal_register_id]
        );
        const shift = shiftResult.rows[0] || null;
        const suggestedOpeningCashMinor = await loadSuggestedOpeningCash(client, shift);
        let phase1CloseBinding = binding;
        let phase1CloseRuntimeConfigResolvable = runtimeConfigResolvable;
        if (shift?.open_operation_id) {
            const openerBinding = await client.query(
                `SELECT candidate.*
                   FROM fiscal_operations open_operation
                   JOIN fiscal_cashier_bindings candidate
                     ON candidate.fiscal_profile_id = open_operation.fiscal_profile_id
                    AND candidate.fiscal_register_id = open_operation.fiscal_register_id
                    AND candidate.fiscal_location_id = open_operation.fiscal_location_id
                    AND candidate.provider = open_operation.provider
                    AND candidate.provider_cashier_id IS NOT DISTINCT FROM open_operation.provider_cashier_id
                    AND candidate.provider_cashier_login_ref = open_operation.cashier_credential_ref
                    AND candidate.status = 'active'
                  WHERE open_operation.id = $1
                    AND open_operation.fiscal_shift_id = $2
                    AND open_operation.fiscal_profile_id = $3
                    AND open_operation.fiscal_register_id = $4
                    AND open_operation.operation_type = 'shift_open'
                    AND open_operation.provider = 'checkbox'
                    AND NULLIF(BTRIM(open_operation.cashier_credential_ref), '') IS NOT NULL
                  LIMIT 2`,
                [shift.open_operation_id, shift.id, row.fiscal_profile_id, row.fiscal_register_id]
            );
            phase1CloseBinding = openerBinding.rows.length === 1 ? openerBinding.rows[0] : null;
            phase1CloseRuntimeConfigResolvable = false;
            if (checkboxIntegrationEnabled && row.feature_enabled && phase1CloseBinding) {
                const registerCredentialRef = String(row.provider_license_ref ?? '').trim();
                const cashierCredentialRef = String(phase1CloseBinding.provider_cashier_login_ref ?? '').trim();
                if (registerCredentialRef && cashierCredentialRef) {
                    try {
                        loadCheckboxRuntimeConfig({
                            env: process.env,
                            credentialRef: cashierCredentialRef,
                            licenseRef: registerCredentialRef,
                            expectedIsTest: row.register_expected_is_test
                        });
                        phase1CloseRuntimeConfigResolvable = true;
                    } catch (_) {
                        phase1CloseRuntimeConfigResolvable = false;
                    }
                }
            }
        }
        const proShiftActive = shift && ['opening', 'open', 'closing'].includes(String(shift.status || '').toLowerCase());
        const checklist = cashierProEnabled && proShiftActive ? await buildCloseChecklist(client, shift) : null;
        const closeBlockerCount = shift ? await countPhase1CloseBlockers(client, {
            fiscalProfileId: row.fiscal_profile_id,
            fiscalRegisterId: row.fiscal_register_id
        }) : 0;
        const phase1Close = resolvePhase1CloseAvailability({
            user,
            binding: phase1CloseBinding,
            registerMetadata: row.register_metadata,
            shift,
            stoppedClose: await loadStoppedShiftClose(client, shift),
            blockerCount: closeBlockerCount,
            checkboxIntegrationEnabled,
            registerFeatureEnabled: Boolean(row.feature_enabled),
            runtimeConfigResolvable: phase1CloseRuntimeConfigResolvable
        });
        const sharedTestDay = await require('./sharedTestDayService').loadSharedTestDayState(client, {
            user, shift, routeOptionId, profileId: row.fiscal_profile_id, registerId: row.fiscal_register_id
        });
        phase1Close.testDrainActive = sharedTestDay.visible && sharedTestDay.localDrainBlocked;
        phase1Close.salesStopped = hasShiftStoppedTakingSales(shift);
        return {
            sharedTestDay,
            checkboxIntegrationEnabled,
            cashierProEnabled,
            mappingExists: true,
            registerFeatureEnabled: Boolean(row.feature_enabled),
            runtimeConfigResolvable,
            readinessCode,
            fiscalProfileId: Number(row.fiscal_profile_id),
            crmProfileKey: routedBusinessContext || row.crm_profile_key,
            legalEntityKey: row.legal_entity_key,
            legalEntityName: row.legal_entity_name,
            fiscalLocationId: Number(row.fiscal_location_id),
            locationAlias: row.location_alias,
            fiscalRegisterId: Number(row.fiscal_register_id),
            registerAlias: row.register_alias,
            registerDisplayName: row.register_display_name,
            provider: row.provider,
            featureEnabled: Boolean(row.feature_enabled),
            shift: shift ? {
                id: Number(shift.id),
                status: shift.status,
                lifecycleStage: shift.lifecycle_stage || null,
                openedAt: shift.opened_at || null,
                closedAt: shift.closed_at || null,
                fromPreviousDay: isShiftFromPreviousDay(shift),
                closeReminderDue: isShiftCloseReminderDue(shift),
                openingCashMinor: recordedOpeningCashMinor(shift)?.toString() ?? null,
                suggestedOpeningCashMinor,
                cashCount: projectCashCount(shift)
            } : null,
            phase1Close,
            checklist
        };
    });
}
async function createServiceIn({ user, body = {}, idempotencyKey }) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    assertFinalConfirmation(body, 'Готівку внесено — створити службове внесення');
    const fiscalProfileId = normalizePositiveId(body.fiscalProfileId || body.fiscal_profile_id, 'fiscal_profile_required');
    const fiscalRegisterId = normalizePositiveId(body.fiscalRegisterId || body.fiscal_register_id, 'fiscal_register_required');
    const fiscalLocationId = normalizePositiveId(body.fiscalLocationId || body.fiscal_location_id, 'fiscal_location_required');
    const crmProfileKey = String(body.crmProfileKey || body.crm_profile_key || '').trim();
    const minor = amountMinor(body.amountMinor ?? body.amount_minor, 'service_in_amount_required');

    return withTransaction(async client => {
        await authorizeFiscalAction(client, {
            user,
            action: 'fiscal.service_in',
            fiscalProfileId,
            crmProfileKey,
            fiscalLocationId,
            fiscalRegisterId
        });
        const shift = await assertOpenShift(client, { fiscalProfileId, fiscalRegisterId });
        const { fiscalConfig } = await loadImmutableProviderConfiguration(client, {
            user,
            fiscalProfileId,
            fiscalLocationId,
            fiscalRegisterId,
            crmProfileKey
        });
        const providerRequestUuid = crypto.randomUUID();
        const reason = body.reason || null;
        const operation = await client.query(
            `INSERT INTO fiscal_operations (
                 fiscal_profile_id, fiscal_register_id, fiscal_shift_id, operation_type, status,
                 approval_required, server_approval_status, idempotency_key, provider, provider_operation_id, amount_minor, currency,
                 request_snapshot, initiated_by_user_id,
                 provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
                 register_credential_ref, cashier_credential_ref, expected_is_test, fiscal_configuration_hash,
                 fiscal_location_id, external_stage
             )
             VALUES ($1, $2, $3, 'service_in', 'pending', FALSE, 'not_required', $4, 'checkbox', $5, $6, 'UAH', $7::jsonb, $8,
                     $9, $10, $11, $12, $13, $14, $15, $16, $17, 'auth')
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING *`,
            [
                fiscalProfileId,
                fiscalRegisterId,
                shift.id,
                `fiscal_operation:service_in:${key}`,
                providerRequestUuid,
                toPostgresBigint(minor, { allowZero: false }),
                JSON.stringify({
                    reason,
                    provider_request_uuid: providerRequestUuid,
                    external_stage: 'auth',
                    fiscal_configuration_hash: fiscalConfig.hash,
                    provider_context: fiscalConfig.snapshot
                }),
                user?.id || null,
                fiscalConfig.snapshot.provider_organization_id,
                fiscalConfig.snapshot.provider_outlet_id,
                fiscalConfig.snapshot.provider_register_id,
                fiscalConfig.snapshot.provider_cashier_id,
                fiscalConfig.snapshot.register_credential_ref,
                fiscalConfig.snapshot.cashier_credential_ref,
                fiscalConfig.snapshot.expected_is_test,
                fiscalConfig.hash,
                fiscalConfig.snapshot.fiscal_location_id
            ]
        );
        if (!operation.rows.length) {
            const previous = (await client.query(
                `SELECT id, fiscal_profile_id, fiscal_register_id, fiscal_shift_id, amount_minor,
                        provider_operation_id, request_snapshot, initiated_by_user_id
                   FROM fiscal_operations
                  WHERE idempotency_key = $1`,
                [`fiscal_operation:service_in:${key}`]
            )).rows[0];
            if (!previous
                || Number(previous.fiscal_profile_id) !== fiscalProfileId
                || Number(previous.fiscal_register_id) !== fiscalRegisterId
                || BigInt(previous.amount_minor) !== BigInt(minor)
                || (safeJsonObject(previous.request_snapshot).reason || null) !== reason
                || Number(previous.initiated_by_user_id) !== Number(user?.id)) {
                throw new CashierOperationsError('service_in_idempotency_conflict', 'Same service-in idempotency key was used with different request data', { status: 409 });
            }
            return {
                replayed: true,
                operationId: Number(previous.id),
                fiscalShiftId: previous.fiscal_shift_id == null ? null : Number(previous.fiscal_shift_id),
                providerRequestUuid: previous.provider_operation_id || null
            };
        }
        await insertOutboxJob(client, {
            fiscalProfileId,
            fiscalOperationId: operation.rows[0].id,
            jobType: 'service_receipt',
            idempotencyKey: `payment_outbox:service_in:${operation.rows[0].id}`,
            payload: { provider: 'checkbox', provider_request_uuid: providerRequestUuid, operation_type: 'service_in', external_stage: 'auth' }
        });
        await insertAudit(client, {
            fiscalProfileId,
            actorUserId: user?.id,
            eventType: 'fiscal_service_in_requested',
            entityTable: 'fiscal_operations',
            entityId: operation.rows[0].id,
            idempotencyKey: `fiscal_service_in_requested:${operation.rows[0].id}`,
            afterSnapshot: { amount_minor: minor.toString(), fiscal_shift_id: Number(shift.id) }
        });
        return { replayed: false, operationId: Number(operation.rows[0].id), fiscalShiftId: Number(shift.id), providerRequestUuid };
    });
}

async function createServiceOutRequest({
    user,
    body = {},
    idempotencyKey,
    requireServiceOutRuntimeEnabled = false,
    env = process.env,
    routeResolver = resolveFiscalSaleRoute
} = {}) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    const reason = requireReason(body.reason, 'service_out_reason_required');
    const minor = amountMinor(body.amountMinor ?? body.amount_minor, 'service_out_amount_required');

    return withTransaction(async client => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`fiscal_operation:service_out:${key}`]);
        const scope = await resolveServiceOutRequestScope(client, {
            user,
            action: 'fiscal.service_out.request',
            body,
            routeResolver
        });
        if (requireServiceOutRuntimeEnabled) {
            assertServiceOutMutationRuntimeEnabled({ env, route: scope.route });
        }
        const { fiscalProfileId, fiscalRegisterId, fiscalLocationId, crmProfileKey } = scope;
        const requestFingerprint = fingerprint({
            endpoint: 'create_service_out_request',
            fiscalProfileId,
            fiscalLocationId,
            fiscalRegisterId,
            crmProfileKey,
            businessContext: scope.authorizationCrmProfileKey,
            routeOptionId: scope.route?.routeOptionId || null,
            amountMinor: minor.toString(),
            reason
        });
        const existing = await loadServiceOutOperationRow(client, { idempotencyKey: key });
        if (existing) {
            await assertServiceOutOperationAccess(client, { user, operation: existing });
            const existingSnapshot = safeJsonObject(existing.request_snapshot);
            if (Number(existing.initiated_by_user_id) !== Number(user?.id)
                || existingSnapshot.request_fingerprint !== requestFingerprint) {
                throw new CashierOperationsError('service_out_idempotency_conflict', 'Same service-out idempotency key was used with different request data', { status: 409 });
            }
            return {
                replayed: true,
                operationId: Number(existing.id),
                fiscalShiftId: existing.fiscal_shift_id == null ? null : Number(existing.fiscal_shift_id),
                providerRequestUuid: existing.provider_operation_id || null,
                operation: projectServiceOutOperation(existing, { user })
            };
        }
        const shift = await assertOpenShift(client, { fiscalProfileId, fiscalRegisterId });
        await assertCashAvailableForServiceOut(client, shift, minor);
        const { fiscalConfig } = await loadImmutableProviderConfiguration(client, {
            user,
            fiscalProfileId,
            fiscalLocationId,
            fiscalRegisterId,
            crmProfileKey
        });
        const providerRequestUuid = crypto.randomUUID();
        const operation = await client.query(
            `INSERT INTO fiscal_operations (
                 fiscal_profile_id, fiscal_register_id, fiscal_shift_id, operation_type, status,
                 approval_required, server_approval_status, idempotency_key, provider, provider_operation_id, amount_minor, currency,
                 request_snapshot, initiated_by_user_id,
                 provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
                 register_credential_ref, cashier_credential_ref, expected_is_test, fiscal_configuration_hash,
                 fiscal_location_id, external_stage
             )
             VALUES ($1, $2, $3, 'service_out', 'blocked', TRUE, 'required', $4, 'checkbox', $5, $6, 'UAH', $7::jsonb, $8,
                     $9, $10, $11, $12, $13, $14, $15, $16, $17, 'auth')
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING *`,
            [
                fiscalProfileId,
                fiscalRegisterId,
                shift.id,
                `fiscal_operation:service_out:${key}`,
                providerRequestUuid,
                toPostgresBigint(minor, { allowZero: false }),
                JSON.stringify(serviceOutSnapshot({
                    scope,
                    reason,
                    providerRequestUuid,
                    fiscalConfig,
                    requestFingerprint
                })),
                user?.id || null,
                fiscalConfig.snapshot.provider_organization_id,
                fiscalConfig.snapshot.provider_outlet_id,
                fiscalConfig.snapshot.provider_register_id,
                fiscalConfig.snapshot.provider_cashier_id,
                fiscalConfig.snapshot.register_credential_ref,
                fiscalConfig.snapshot.cashier_credential_ref,
                fiscalConfig.snapshot.expected_is_test,
                fiscalConfig.hash,
                fiscalConfig.snapshot.fiscal_location_id
            ]
        );
        if (!operation.rows.length) {
            const replayed = await loadServiceOutOperationRow(client, { idempotencyKey: key });
            if (!replayed) {
                throw new CashierOperationsError('service_out_idempotency_conflict', 'Service-out idempotency replay could not be recovered', { status: 409 });
            }
            await assertServiceOutOperationAccess(client, { user, operation: replayed });
            const replayedSnapshot = safeJsonObject(replayed.request_snapshot);
            if (Number(replayed.initiated_by_user_id) !== Number(user?.id)
                || replayedSnapshot.request_fingerprint !== requestFingerprint) {
                throw new CashierOperationsError('service_out_idempotency_conflict', 'Same service-out idempotency key was used with different request data', { status: 409 });
            }
            return {
                replayed: true,
                operationId: Number(replayed.id),
                fiscalShiftId: replayed.fiscal_shift_id == null ? null : Number(replayed.fiscal_shift_id),
                providerRequestUuid: replayed.provider_operation_id || null,
                operation: projectServiceOutOperation(replayed, { user })
            };
        }
        await insertAudit(client, {
            fiscalProfileId,
            actorUserId: user?.id,
            eventType: 'fiscal_service_out_requested',
            entityTable: 'fiscal_operations',
            entityId: operation.rows[0].id,
            idempotencyKey: `fiscal_service_out_requested:${operation.rows[0].id}`,
            afterSnapshot: { amount_minor: minor.toString(), fiscal_shift_id: Number(shift.id), reason }
        });
        return {
            replayed: false,
            operationId: Number(operation.rows[0].id),
            fiscalShiftId: Number(shift.id),
            providerRequestUuid,
            operation: projectServiceOutOperation(operation.rows[0], { user })
        };
    });
}

async function approveServiceOut({
    user,
    operationId,
    body = {},
    idempotencyKey,
    requireServiceOutRuntimeEnabled = false,
    env = process.env
} = {}) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    const targetOperationId = normalizePositiveId(operationId, 'fiscal_operation_required');
    if (!canUseAction(user, 'fiscal.service_out.approve')) {
        throw new FiscalAccessError('fiscal_capability_denied', 'User lacks the required payment/fiscal capability');
    }

    const transactionResult = await withTransaction(async client => {
        const locked = await client.query(
            `SELECT fo.*, fr.fiscal_location_id, fp.crm_profile_key
               FROM fiscal_operations fo
               JOIN fiscal_registers fr
                 ON fr.id = fo.fiscal_register_id
                AND fr.fiscal_profile_id = fo.fiscal_profile_id
               JOIN fiscal_profiles fp
                 ON fp.id = fo.fiscal_profile_id
              WHERE fo.id = $1
              FOR UPDATE`,
            [targetOperationId]
        );
        const operation = locked.rows[0];
        if (!operation || operation.operation_type !== 'service_out') {
            throw new CashierOperationsError('service_out_not_found', 'Service-out operation not found', { status: 404 });
        }
        if (operation.status !== 'blocked') {
            throw new CashierOperationsError('service_out_not_pending_approval', 'Service-out is not pending approval', { status: 409 });
        }
        requireBusinessContextAccess(user, serviceOutAuthorizationBusiness(operation), 'fiscal.service_out.approve');
        if (requireServiceOutRuntimeEnabled) {
            assertServiceOutMutationRuntimeEnabled({ env, operation });
        }
        const binding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: operation.fiscal_profile_id,
            fiscalRegisterId: operation.fiscal_register_id,
            forUpdate: true
        });
        assertBindingAllowsAction(binding, 'fiscal.service_out.approve');
        const approvalShift = (await client.query(
            // The register row locked above already serializes approvals; locking the
            // shift here as well would invert the lock order used by new requests.
            'SELECT * FROM fiscal_shifts WHERE id = $1 AND fiscal_profile_id = $2',
            [operation.fiscal_shift_id, operation.fiscal_profile_id]
        )).rows[0];
        if (!approvalShift) {
            throw new CashierOperationsError('shift_not_open', 'Fiscal shift must be open for this operation', { status: 409 });
        }
        await assertCashAvailableForServiceOut(client, approvalShift, operation.amount_minor);
        const approvalResult = await approveFiscalAction({
            actor: user,
            binding,
            operation,
            actionType: 'fiscal.service_out.approve',
            providedPin: body.pin || body.actionPin || body.action_pin,
            context: { operation_id: targetOperationId, idempotency_key: key }
        });
        if (!approvalResult.ok) {
            await persistApprovalPinResult(client, {
                fiscalProfileId: operation.fiscal_profile_id,
                actorUserId: user?.id,
                binding,
                result: approvalResult
            });
            return { pinFailureCode: approvalResult.code };
        }
        await persistApprovalPinResult(client, { fiscalProfileId: operation.fiscal_profile_id, actorUserId: user?.id, binding, result: approvalResult });
        const approval = await insertAndConsumeApproval(client, {
            approvalResult,
            operation,
            actionType: 'fiscal.service_out.approve',
            actorUserId: user?.id
        });
        const providerRequestUuid = String(operation.provider_operation_id || '').trim();
        if (!providerRequestUuid || !operation.fiscal_configuration_hash) {
            throw new CashierOperationsError('service_out_provider_snapshot_missing', 'Service-out immutable provider snapshot is missing', { status: 409 });
        }
        const approved = await client.query(
            `UPDATE fiscal_operations
                SET status = 'pending',
                    approval_id = $2,
                    approved_by_user_id = $3,
                    server_approval_status = 'consumed'
              WHERE id = $1
                AND status = 'blocked'
                AND server_approval_status = 'required'
                AND approval_id IS NULL
                AND provider_operation_id = $4
                AND fiscal_configuration_hash IS NOT NULL
              RETURNING id`,
            [operation.id, approval.id, user?.id || null, providerRequestUuid]
        );
        if (!approved.rows.length) {
            throw new CashierOperationsError('service_out_approval_conflict', 'Service-out approval state changed concurrently', { status: 409 });
        }
        await insertOutboxJob(client, {
            fiscalProfileId: operation.fiscal_profile_id,
            fiscalOperationId: operation.id,
            jobType: 'service_receipt',
            idempotencyKey: `payment_outbox:service_out:${operation.id}`,
            payload: { provider: 'checkbox', provider_request_uuid: providerRequestUuid, operation_type: 'service_out', external_stage: 'auth' }
        });
        await insertAudit(client, {
            fiscalProfileId: operation.fiscal_profile_id,
            actorUserId: user?.id,
            eventType: 'fiscal_service_out_approved',
            entityTable: 'fiscal_operations',
            entityId: operation.id,
            idempotencyKey: `fiscal_service_out_approved:${operation.id}:${approval.id}`,
            beforeSnapshot: { status: operation.status },
            afterSnapshot: { status: 'pending', approval_id: Number(approval.id) }
        });
        return { operationId: Number(operation.id), approvalId: Number(approval.id), providerRequestUuid };
    });
    if (transactionResult.pinFailureCode) {
        throw new FiscalApprovalError(transactionResult.pinFailureCode, transactionResult.pinFailureCode);
    }
    return withTransaction(async client => {
        const operation = await loadServiceOutOperationRow(client, { operationId: transactionResult.operationId });
        await assertServiceOutOperationAccess(client, { user, operation });
        return {
            ...transactionResult,
            operation: projectServiceOutOperation(operation, { user })
        };
    });
}

async function listServiceOutRequests({
    user,
    businessContext,
    routeOptionId,
    requireServiceOutRuntimeEnabled = false,
    env = process.env
} = {}) {
    return withTransaction(async client => {
        const result = await listServiceOutOperationsForRoute(client, {
            user,
            businessContext,
            routeOptionId
        });
        if (requireServiceOutRuntimeEnabled) {
            assertServiceOutMutationRuntimeEnabled({ env, route: result.route });
        }
        delete result.route;
        return result;
    });
}

async function getServiceOutRequest({
    user,
    operationId,
    requireServiceOutRuntimeEnabled = false,
    env = process.env
} = {}) {
    return withTransaction(async client => {
        const operation = await loadServiceOutOperationRow(client, { operationId });
        await assertServiceOutOperationAccess(client, { user, operation });
        if (requireServiceOutRuntimeEnabled) {
            assertServiceOutMutationRuntimeEnabled({ env, operation });
        }
        return { operation: projectServiceOutOperation(operation, { user }) };
    });
}

async function recoverServiceOutRequest({ user, idempotencyKey } = {}) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    return withTransaction(async client => {
        const operation = await loadServiceOutOperationRow(client, { idempotencyKey: key });
        if (!operation) {
            throw new CashierOperationsError('service_out_not_found', 'Service-out operation not found', { status: 404 });
        }
        await assertServiceOutOperationAccess(client, { user, operation });
        return {
            replayed: true,
            operationId: Number(operation.id),
            fiscalShiftId: operation.fiscal_shift_id == null ? null : Number(operation.fiscal_shift_id),
            operation: projectServiceOutOperation(operation, { user })
        };
    });
}

async function cancelServiceOutRequest({ user, operationId, idempotencyKey } = {}) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    return withTransaction(async client => {
        const targetOperationId = normalizePositiveId(operationId, 'fiscal_operation_required');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`fiscal_operation:service_out_cancel:${targetOperationId}`]);
        const operation = await loadServiceOutOperationRow(client, { operationId: targetOperationId, forUpdate: true });
        const access = await assertServiceOutOperationAccess(client, { user, operation, action: 'cancel' });
        if (access.role !== 'requester') {
            throw new FiscalAccessError('service_out_cancel_denied', 'Only the service-out requester may cancel the request');
        }
        if (operation.status === 'cancelled') {
            return {
                replayed: true,
                cancelled: true,
                operationId: Number(operation.id),
                fiscalShiftId: operation.fiscal_shift_id == null ? null : Number(operation.fiscal_shift_id),
                operation: projectServiceOutOperation(operation, { user })
            };
        }
        if (!canCancelServiceOutOperation(operation, user)) {
            throw new CashierOperationsError('service_out_cancel_forbidden', 'Service-out request cannot be cancelled after approval or provider handoff', { status: 409 });
        }
        const cancelled = await client.query(
            `UPDATE fiscal_operations fo
                SET status = 'cancelled',
                    server_approval_status = 'revoked',
                    completed_at = NOW(),
                    last_error_code = NULL,
                    last_error_message = NULL
              WHERE fo.id = $1
                AND fo.operation_type = 'service_out'
                AND fo.initiated_by_user_id = $2
                AND fo.status = 'blocked'
                AND fo.server_approval_status = 'required'
                AND fo.approval_id IS NULL
                AND fo.approved_by_user_id IS NULL
                AND fo.sent_at IS NULL
                AND NOT EXISTS (
                    SELECT 1
                      FROM payment_outbox_jobs job
                     WHERE job.fiscal_profile_id = fo.fiscal_profile_id
                       AND job.fiscal_operation_id = fo.id
                       AND job.job_type = 'service_receipt'
                )
              RETURNING fo.*,
                    (SELECT fp.crm_profile_key FROM fiscal_profiles fp WHERE fp.id = fo.fiscal_profile_id) AS crm_profile_key,
                    (SELECT fr.fiscal_location_id FROM fiscal_registers fr WHERE fr.id = fo.fiscal_register_id AND fr.fiscal_profile_id = fo.fiscal_profile_id) AS fiscal_location_id,
                    0::int AS outbox_count`,
            [operation.id, user?.id || null]
        );
        if (!cancelled.rows.length) {
            throw new CashierOperationsError('service_out_cancel_conflict', 'Service-out request changed before cancellation completed', { status: 409 });
        }
        await insertAudit(client, {
            fiscalProfileId: operation.fiscal_profile_id,
            actorUserId: user?.id,
            eventType: 'fiscal_service_out_cancelled',
            entityTable: 'fiscal_operations',
            entityId: operation.id,
            idempotencyKey: `fiscal_service_out_cancelled:${operation.id}:${key}`,
            beforeSnapshot: { status: operation.status, server_approval_status: operation.server_approval_status },
            afterSnapshot: { status: 'cancelled', server_approval_status: 'revoked' }
        });
        return {
            replayed: false,
            cancelled: true,
            operationId: Number(cancelled.rows[0].id),
            fiscalShiftId: cancelled.rows[0].fiscal_shift_id == null ? null : Number(cancelled.rows[0].fiscal_shift_id),
            operation: projectServiceOutOperation(cancelled.rows[0], { user })
        };
    });
}


async function persistApprovalPinResult(client, { fiscalProfileId, actorUserId, binding, result }) {
    if (!result?.bindingPatch || !binding?.id) return;
    const patch = result.bindingPatch;
    await client.query(
        `UPDATE fiscal_cashier_bindings
            SET pin_failed_attempts = COALESCE($2, pin_failed_attempts),
                pin_last_failed_at = COALESCE($3, pin_last_failed_at),
                pin_locked_until = $4,
                pin_last_verified_at = COALESCE($5, pin_last_verified_at)
          WHERE id = $1`,
        [binding.id, patch.pin_failed_attempts ?? null, patch.pin_last_failed_at ?? null, patch.pin_locked_until ?? null, patch.pin_last_verified_at ?? null]
    );
    if (result.auditEvent) {
        await insertAudit(client, {
            fiscalProfileId,
            actorUserId,
            eventType: result.auditEvent.event_type,
            entityTable: result.auditEvent.entity_table,
            entityId: result.auditEvent.entity_id,
            idempotencyKey: `${result.auditEvent.event_type}:${result.auditEvent.entity_id}:${Date.now()}:${Math.random().toString(36).slice(2)}`,
            afterSnapshot: result.auditEvent.metadata || {}
        });
    }
}

async function safePublishFiscalEvent(
    client,
    eventType,
    payload,
    aggregateType,
    aggregateId,
    idempotencyKey,
    publish = publishInTransaction
) {
    const savepoint = 'cashier_operations_event_publish';
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
        await publish(client, eventType, payload, aggregateType, aggregateId, idempotencyKey);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    } catch (_) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        // EventBus/Hermes failures must not roll back fiscal decisions or audit evidence.
    }
}

function sanitizeOperatorReference(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    return text.replace(/[^\p{L}\p{N}\s._:\/#-]/gu, '').replace(/\s+/g, ' ').slice(0, 160) || null;
}

async function insertApproval(client, approval) {
    const result = await client.query(
        `INSERT INTO fiscal_action_approvals (
             fiscal_profile_id, fiscal_register_id, fiscal_operation_id, action_type,
             target_table, target_id, status, requested_by_user_id, approved_by_user_id,
             approval_hash, approval_context, approved_at, expires_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13)
         RETURNING *`,
        [
            approval.fiscal_profile_id,
            approval.fiscal_register_id,
            approval.fiscal_operation_id,
            approval.action_type,
            approval.target_table,
            approval.target_id,
            approval.status,
            approval.requested_by_user_id,
            approval.approved_by_user_id,
            approval.approval_hash,
            JSON.stringify(approval.approval_context || {}),
            approval.approved_at,
            approval.expires_at
        ]
    );
    return result.rows[0];
}

async function insertAndConsumeApproval(client, { approvalResult, operation, actionType, actorUserId }) {
    const approval = await insertApproval(client, approvalResult.approval);
    const consumed = await consumeFiscalApprovalInTransaction(client, approval, {
        operationId: operation.id,
        actionType,
        actorUserId
    });
    await insertAudit(client, {
        fiscalProfileId: operation.fiscal_profile_id,
        actorUserId,
        eventType: 'fiscal_action_approval_consumed',
        entityTable: 'fiscal_action_approvals',
        entityId: approval.id,
        idempotencyKey: `fiscal_action_approval_consumed:${approval.id}`,
        afterSnapshot: {
            fiscal_operation_id: Number(operation.id),
            action_type: consumed.action_type,
            consumed: true
        }
    });
    return consumed;
}

async function loadShiftForUserAction(client, { user, shiftId, action }) {
    if (action !== 'fiscal.audit.view') {
        const scoped = (await client.query('SELECT fiscal_profile_id, fiscal_register_id FROM fiscal_shifts WHERE id=$1',
            [normalizePositiveId(shiftId, 'fiscal_shift_required')])).rows[0];
        if (!scoped) throw new CashierOperationsError('shift_not_found', 'Fiscal shift not found', { status: 404 });
        await lockFiscalRegister(client, scoped.fiscal_profile_id, scoped.fiscal_register_id);
    }
    const result = await client.query(
        `SELECT fs.*, fr.fiscal_location_id, fr.register_alias, fp.crm_profile_key,
                COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test
           FROM fiscal_shifts fs
           JOIN fiscal_registers fr
             ON fr.id = fs.fiscal_register_id
            AND fr.fiscal_profile_id = fs.fiscal_profile_id
           JOIN fiscal_profiles fp
             ON fp.id = fs.fiscal_profile_id
          WHERE fs.id = $1
          FOR UPDATE`,
        [normalizePositiveId(shiftId, 'fiscal_shift_required')]
    );
    const shift = result.rows[0];
    if (!shift) throw new CashierOperationsError('shift_not_found', 'Fiscal shift not found', { status: 404 });
    if (normalizeBoolean(shift.register_expected_is_test) === true && !canUseAction(user, 'fiscal.configure')) {
        const routeOptionId = { event_genix: 'park_test', dar: 'dar_test' }[shift.business_context];
        const route = await resolveFiscalSaleRoute({ client, user, routeOptionId, businessContext: shift.business_context });
        if (Number(route.mapping.fiscal_profile_id) !== Number(shift.fiscal_profile_id)
            || Number(route.mapping.fiscal_location_id) !== Number(shift.fiscal_location_id)
            || Number(route.mapping.fiscal_register_id) !== Number(shift.fiscal_register_id)) {
            throw new CashierOperationsError('fiscal_test_cashier_scope_invalid', 'Shift does not match the test cashier route', { status: 403 });
        }
        require('./fiscalSaleRouteService').assertTestCashierAction({ user, route, action });
        // Approval-required reconciliation must still pass its existing approval policy below.
        if (action !== 'fiscal.reconcile') return shift;
    }
    if (action === 'fiscal.reconcile') {
        if (!canUseAction(user, action)) {
            throw new FiscalAccessError('fiscal_capability_denied', 'User lacks the required payment/fiscal capability', { action });
        }
        const binding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalRegisterId: shift.fiscal_register_id
        });
        assertBindingAllowsAction(binding, action);
    } else {
        await authorizeFiscalAction(client, {
            user,
            action,
            fiscalProfileId: shift.fiscal_profile_id,
            crmProfileKey: shift.crm_profile_key,
            fiscalLocationId: shift.fiscal_location_id,
            fiscalRegisterId: shift.fiscal_register_id
        });
    }
    return shift;
}

async function buildCloseChecklist(client, shift) {
    const blockers = await client.query(
        `SELECT id, operation_type, status
           FROM fiscal_operations
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND fiscal_shift_id = $3
            AND status = ANY($4::text[])
          ORDER BY id`,
        [shift.fiscal_profile_id, shift.fiscal_register_id, shift.id, CLOSE_BLOCKER_STATUSES]
    );
    const totals = await client.query(
        `SELECT
             COALESCE(SUM(CASE WHEN pa.payment_method = 'cash' THEN pa.amount_minor ELSE 0 END), 0)::bigint AS cash_expected_minor,
             COALESCE(SUM(CASE WHEN pa.payment_method = 'card_terminal' THEN pa.amount_minor ELSE 0 END), 0)::bigint AS terminal_expected_minor
           FROM payment_allocations pa
           JOIN payment_orders po
             ON po.id = pa.payment_order_id
            AND po.fiscal_profile_id = pa.fiscal_profile_id
           JOIN fiscal_operations fo
             ON fo.payment_order_id = po.id
            AND fo.fiscal_profile_id = po.fiscal_profile_id
            AND fo.operation_type = 'sale'
          WHERE pa.fiscal_profile_id = $1
            AND fo.fiscal_register_id = $2
            AND fo.fiscal_shift_id = $3
            AND pa.status = 'recorded'`,
        [shift.fiscal_profile_id, shift.fiscal_register_id, shift.id]
    );
    const service = await client.query(
        `SELECT
             COALESCE(SUM(CASE WHEN operation_type = 'service_in' AND status IN ('pending','fiscalized') THEN amount_minor ELSE 0 END), 0)::bigint AS service_in_minor,
             COALESCE(SUM(CASE WHEN operation_type = 'service_out' AND status IN ('pending','fiscalized') THEN amount_minor ELSE 0 END), 0)::bigint AS service_out_minor
           FROM fiscal_operations
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND fiscal_shift_id = $3`,
        [shift.fiscal_profile_id, shift.fiscal_register_id, shift.id]
    );
    const refunds = await client.query(
        `SELECT
             COALESCE(SUM(CASE WHEN refund_method = 'cash' THEN amount_minor ELSE 0 END), 0)::bigint AS cash_refunds_minor,
             COALESCE(SUM(CASE WHEN refund_method = 'card_terminal' THEN amount_minor ELSE 0 END), 0)::bigint AS terminal_refunds_minor
           FROM payment_refunds
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND fiscal_shift_id = $3
            AND money_refund_status IN ('pending','refunded','unknown')`,
        [shift.fiscal_profile_id, shift.fiscal_register_id, shift.id]
    );
    const saleCash = BigInt(totals.rows[0]?.cash_expected_minor || 0);
    const saleTerminal = BigInt(totals.rows[0]?.terminal_expected_minor || 0);
    const serviceIn = BigInt(service.rows[0]?.service_in_minor || 0);
    const serviceOut = BigInt(service.rows[0]?.service_out_minor || 0);
    const cashRefunds = BigInt(refunds.rows[0]?.cash_refunds_minor || 0);
    const terminalRefunds = BigInt(refunds.rows[0]?.terminal_refunds_minor || 0);
    const openingCash = recordedOpeningCashMinor(shift) ?? 0n;
    return {
        pendingUnknownOperations: blockers.rows.map(row => ({ id: Number(row.id), type: row.operation_type, status: row.status })),
        cashExpectedMinor: String(openingCash + saleCash + serviceIn - serviceOut - cashRefunds),
        openingCashMinor: openingCash.toString(),
        terminalExpectedMinor: String(saleTerminal - terminalRefunds),
        salesCashMinor: String(saleCash),
        salesTerminalMinor: String(saleTerminal),
        serviceInMinor: serviceIn.toString(),
        serviceOutMinor: serviceOut.toString(),
        cashRefundsMinor: cashRefunds.toString(),
        terminalRefundsMinor: terminalRefunds.toString()
    };
}

function computeDifference({ checklist, body }) {
    const actualCash = nullableAmountMinor(body.cashActualMinor ?? body.cash_actual_minor);
    const actualTerminal = nullableAmountMinor(body.terminalReportTotalMinor ?? body.terminal_report_total_minor);
    if (actualCash === null || actualTerminal === null) {
        throw new CashierOperationsError('close_actual_totals_required', 'Cash actual and terminal report totals are required');
    }
    // Cash and terminal are compared separately: 300 missing in the drawer and
    // 300 extra on the terminal are two differences, not a balanced shift.
    const cashDifference = actualCash - BigInt(checklist.cashExpectedMinor);
    const terminalDifference = actualTerminal - BigInt(checklist.terminalExpectedMinor);
    const difference = cashDifference + terminalDifference;
    return {
        actualCash,
        actualTerminal,
        difference,
        hasDifference: cashDifference !== 0n || terminalDifference !== 0n,
        differenceSnapshot: {
            difference_minor: difference.toString(),
            cash_difference_minor: cashDifference.toString(),
            terminal_difference_minor: terminalDifference.toString()
        }
    };
}

async function createReconciliationRevision({ user, shiftId, body = {}, idempotencyKey }) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');

    const transactionResult = await withTransaction(async client => {
        const shift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.reconcile' });
        await assertRegisterAccepting(client, shift.fiscal_profile_id, shift.fiscal_register_id);
        const checklist = await buildCloseChecklist(client, shift);
        const { actualCash, actualTerminal, difference, hasDifference, differenceSnapshot } = computeDifference({ checklist, body });
        let approval = null;
        let approvalOperation = null;
        const reason = hasDifference ? requireReason(body.reason, 'reconciliation_difference_reason_required') : (body.reason || null);
        if (hasDifference) {
            const binding = await loadFiscalCashierBinding(client, {
                userId: user?.id,
                fiscalProfileId: shift.fiscal_profile_id,
                fiscalRegisterId: shift.fiscal_register_id,
                forUpdate: true
            });
            assertBindingAllowsAction(binding, 'fiscal.reconcile');
            await client.query('SAVEPOINT fiscal_reconciliation_before_approval');
            const operationResult = await client.query(
                `INSERT INTO fiscal_operations (
                     fiscal_profile_id, fiscal_register_id, fiscal_shift_id, operation_type, status,
                     approval_required, server_approval_status, idempotency_key, provider, currency,
                     request_snapshot, initiated_by_user_id
                 )
                 VALUES ($1, $2, $3, 'status_lookup', 'blocked', TRUE, 'required', $4, 'checkbox', 'UAH', $5::jsonb, $6)
                 ON CONFLICT (idempotency_key) DO NOTHING
                 RETURNING *`,
                [
                    shift.fiscal_profile_id,
                    shift.fiscal_register_id,
                    shift.id,
                    `fiscal_operation:reconciliation_difference:${shift.id}:${key}`,
                    JSON.stringify({ ...differenceSnapshot, reason }),
                    user?.id || null
                ]
            );
            approvalOperation = operationResult.rows[0];
            if (!approvalOperation) {
                throw new CashierOperationsError('reconciliation_difference_already_requested', 'Reconciliation difference approval was already requested for this idempotency key', { status: 409 });
            }
            const approvalResult = await approveFiscalAction({
                actor: user,
                binding,
                operation: approvalOperation,
                actionType: 'fiscal.reconcile',
                providedPin: body.pin || body.actionPin || body.action_pin,
                context: { fiscal_shift_id: Number(shift.id), idempotency_key: key, ...differenceSnapshot }
            });
            if (!approvalResult.ok) {
                await client.query('ROLLBACK TO SAVEPOINT fiscal_reconciliation_before_approval');
                await persistApprovalPinResult(client, {
                    fiscalProfileId: shift.fiscal_profile_id,
                    actorUserId: user?.id,
                    binding,
                    result: approvalResult
                });
                return { pinFailureCode: approvalResult.code };
            }
            await persistApprovalPinResult(client, { fiscalProfileId: shift.fiscal_profile_id, actorUserId: user?.id, binding, result: approvalResult });
            approval = await insertAndConsumeApproval(client, {
                approvalResult,
                operation: approvalOperation,
                actionType: 'fiscal.reconcile',
                actorUserId: user?.id
            });
            await client.query(
                `UPDATE fiscal_operations
                    SET status = 'not_required',
                        approval_id = $2,
                        approved_by_user_id = $3,
                        server_approval_status = 'consumed'
                  WHERE id = $1`,
                [approvalOperation.id, approval.id, user?.id || null]
            );
        }
        const nextRevision = await client.query(
            `SELECT COALESCE(MAX(revision_number), 0) + 1 AS revision_number
               FROM fiscal_reconciliation_revisions
              WHERE fiscal_profile_id = $1
                AND fiscal_shift_id = $2`,
            [shift.fiscal_profile_id, shift.id]
        );
        const row = await client.query(
            `INSERT INTO fiscal_reconciliation_revisions (
                 fiscal_profile_id, fiscal_register_id, fiscal_shift_id, revision_number,
                 expected_cash_minor, actual_cash_minor, expected_terminal_minor, actual_terminal_minor,
                 difference_minor, currency, reason, approved_by_user_id, created_by_user_id, revision_snapshot
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'UAH', $10, $11, $12, $13::jsonb)
             RETURNING *`,
            [
                shift.fiscal_profile_id,
                shift.fiscal_register_id,
                shift.id,
                nextRevision.rows[0].revision_number,
                checklist.cashExpectedMinor,
                actualCash.toString(),
                checklist.terminalExpectedMinor,
                actualTerminal.toString(),
                difference.toString(),
                reason,
                approval ? user?.id || null : null,
                user?.id || null,
                JSON.stringify({ checklist, ...differenceSnapshot, approval_operation_id: approvalOperation ? Number(approvalOperation.id) : null, approval_id: approval ? Number(approval.id) : null })
            ]
        );
        if (hasDifference) {
            await safePublishFiscalEvent(
                client,
                'reconciliation.difference',
                { fiscalProfileId: Number(shift.fiscal_profile_id), fiscalShiftId: Number(shift.id), differenceMinor: difference.toString(), cashDifferenceMinor: differenceSnapshot.cash_difference_minor, terminalDifferenceMinor: differenceSnapshot.terminal_difference_minor },
                'fiscal_shift',
                String(shift.id),
                `reconciliation.difference:${row.rows[0].id}`
            );
        }
        return { revisionId: Number(row.rows[0].id), fiscalShiftId: Number(shift.id), differenceMinor: difference.toString(), cashDifferenceMinor: differenceSnapshot.cash_difference_minor, terminalDifferenceMinor: differenceSnapshot.terminal_difference_minor, checklist };
    });
    if (transactionResult.pinFailureCode) {
        throw new FiscalApprovalError(transactionResult.pinFailureCode, transactionResult.pinFailureCode);
    }
    return transactionResult;
}

async function closeShift({ user, shiftId, body = {}, idempotencyKey }) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    const result = await withTransaction(async client => {
        const shift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.shift.close' });
        const retry = await requeueStoppedShiftClose(client, { shift, user });
        if (retry) return retry;
        if (shift.status !== 'open') {
            throw new CashierOperationsError('shift_not_open', 'Only open shift can be closed', { status: 409 });
        }
        const checklist = await buildCloseChecklist(client, shift);
        const registerBlockerCount = await countPhase1CloseBlockers(client, {
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalRegisterId: shift.fiscal_register_id
        });
        if (registerBlockerCount > 0) {
            const blockedIdempotencyKey = `shift.close_blocked:${shift.id}:${key}`;
            await safePublishFiscalEvent(
                client,
                'shift.close_blocked',
                {
                    fiscalProfileId: Number(shift.fiscal_profile_id),
                    fiscalRegisterId: Number(shift.fiscal_register_id),
                    fiscalShiftId: Number(shift.id),
                    blockerCount: registerBlockerCount,
                    blockers: checklist.pendingUnknownOperations,
                    phase: 'cashier_pro_shift_close'
                },
                'fiscal_shift',
                String(shift.id),
                blockedIdempotencyKey
            );
            const existingAudit = await client.query(
                `SELECT 1
                   FROM fiscal_audit_events
                  WHERE event_type = 'shift_close_blocked'
                    AND idempotency_key = $1
                  LIMIT 1`,
                [blockedIdempotencyKey]
            );
            if (!existingAudit.rows.length) {
                await insertAudit(client, {
                    fiscalProfileId: shift.fiscal_profile_id,
                    actorUserId: user?.id,
                    eventType: 'shift_close_blocked',
                    entityTable: 'fiscal_shifts',
                    entityId: shift.id,
                    idempotencyKey: blockedIdempotencyKey,
                    afterSnapshot: {
                        blocker_count: registerBlockerCount,
                        phase: 'cashier_pro_shift_close'
                    }
                });
            }
            return { blocked: true, checklist, blockerCount: registerBlockerCount };
        }
        const { actualCash, actualTerminal, difference, hasDifference, differenceSnapshot } = computeDifference({ checklist, body });
        const reason = hasDifference ? requireReason(body.reason, 'shift_close_difference_reason_required') : (body.reason || null);
        let binding = null;
        if (hasDifference) {
            binding = await loadFiscalCashierBinding(client, {
                userId: user?.id,
                fiscalProfileId: shift.fiscal_profile_id,
                fiscalRegisterId: shift.fiscal_register_id,
                forUpdate: true
            });
            assertBindingAllowsAction(binding, 'fiscal.shift.close');
        }
        const { fiscalConfig } = await loadImmutableProviderConfiguration(client, {
            user,
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalLocationId: shift.fiscal_location_id,
            fiscalRegisterId: shift.fiscal_register_id,
            crmProfileKey: shift.crm_profile_key
        });
        const providerRequestUuid = crypto.randomUUID();
        if (hasDifference) {
            await client.query('SAVEPOINT fiscal_shift_close_before_approval');
        }
        const operation = await client.query(
            `INSERT INTO fiscal_operations (
                 fiscal_profile_id, fiscal_register_id, fiscal_shift_id, operation_type, status,
                 approval_required, server_approval_status, idempotency_key, provider, provider_operation_id,
                 currency, request_snapshot, initiated_by_user_id,
                 provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
                 register_credential_ref, cashier_credential_ref, expected_is_test, fiscal_configuration_hash,
                 fiscal_location_id, external_stage
             )
             VALUES ($1, $2, $3, 'shift_close', $4, $5, $6, $7, 'checkbox', $8, 'UAH', $9::jsonb, $10,
                     $11, $12, $13, $14, $15, $16, $17, $18, $19, 'auth')
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING *`,
            [
                shift.fiscal_profile_id,
                shift.fiscal_register_id,
                shift.id,
                hasDifference ? 'blocked' : 'pending',
                hasDifference,
                hasDifference ? 'required' : 'not_required',
                `fiscal_operation:shift_close:${shift.id}:${key}`,
                providerRequestUuid,
                JSON.stringify({
                    close_checklist: checklist,
                    cash_actual_minor: actualCash.toString(),
                    terminal_report_total_minor: actualTerminal.toString(),
                    ...differenceSnapshot,
                    reason,
                    provider_request_uuid: providerRequestUuid,
                    provider_shift_id: shift.provider_shift_id,
                    external_stage: 'auth',
                    fiscal_configuration_hash: fiscalConfig.hash,
                    provider_context: fiscalConfig.snapshot
                }),
                user?.id || null,
                fiscalConfig.snapshot.provider_organization_id,
                fiscalConfig.snapshot.provider_outlet_id,
                fiscalConfig.snapshot.provider_register_id,
                fiscalConfig.snapshot.provider_cashier_id,
                fiscalConfig.snapshot.register_credential_ref,
                fiscalConfig.snapshot.cashier_credential_ref,
                fiscalConfig.snapshot.expected_is_test,
                fiscalConfig.hash,
                fiscalConfig.snapshot.fiscal_location_id
            ]
        );
        const closeOperation = operation.rows[0];
        if (!closeOperation) {
            throw new CashierOperationsError('shift_close_already_requested', 'Shift close was already requested for this idempotency key', { status: 409 });
        }
        let approval = null;
        if (hasDifference) {
            const approvalResult = await approveFiscalAction({
                actor: user,
                binding,
                operation: closeOperation,
                actionType: 'fiscal.shift.close',
                providedPin: body.pin || body.actionPin || body.action_pin,
                context: { fiscal_shift_id: Number(shift.id), idempotency_key: key, ...differenceSnapshot }
            });
            if (!approvalResult.ok) {
                await client.query('ROLLBACK TO SAVEPOINT fiscal_shift_close_before_approval');
                await persistApprovalPinResult(client, {
                    fiscalProfileId: shift.fiscal_profile_id,
                    actorUserId: user?.id,
                    binding,
                    result: approvalResult
                });
                return { pinFailureCode: approvalResult.code };
            }
            await persistApprovalPinResult(client, { fiscalProfileId: shift.fiscal_profile_id, actorUserId: user?.id, binding, result: approvalResult });
            approval = await insertAndConsumeApproval(client, {
                approvalResult,
                operation: closeOperation,
                actionType: 'fiscal.shift.close',
                actorUserId: user?.id
            });
            await client.query(
                `UPDATE fiscal_operations
                    SET status = 'pending',
                        approval_id = $2,
                        approved_by_user_id = $3,
                        server_approval_status = 'consumed'
                  WHERE id = $1`,
                [closeOperation.id, approval.id, user?.id || null]
            );
        }
        await client.query(
            `UPDATE fiscal_shifts
                SET status = 'closing',
                    lifecycle_stage = 'CLOSING',
                    closed_by_user_id = $2,
                    close_operation_id = $3,
                    provider_snapshot = provider_snapshot || $4::jsonb,
                    updated_at = NOW()
              WHERE id = $1`,
            [
                shift.id,
                user?.id || null,
                closeOperation.id,
                JSON.stringify({ close_checklist: checklist, cash_actual_minor: actualCash.toString(), terminal_report_total_minor: actualTerminal.toString(), ...differenceSnapshot, reason, approval_id: approval ? Number(approval.id) : null })
            ]
        );
        await insertOutboxJob(client, {
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalOperationId: closeOperation.id,
            jobType: 'shift_close',
            idempotencyKey: `payment_outbox:shift_close:${closeOperation.id}`,
            payload: { provider: 'checkbox', provider_request_uuid: providerRequestUuid, fiscal_shift_id: Number(shift.id), external_stage: 'auth' }
        });
        return { fiscalShiftId: Number(shift.id), fiscalOperationId: Number(closeOperation.id), status: 'closing', providerRequestUuid, checklist, differenceMinor: difference.toString(), cashDifferenceMinor: differenceSnapshot.cash_difference_minor, terminalDifferenceMinor: differenceSnapshot.terminal_difference_minor };
    });
    if (result?.pinFailureCode) {
        throw new FiscalApprovalError(result.pinFailureCode, result.pinFailureCode);
    }
    if (result?.blocked) {
        throw new CashierOperationsError('shift_close_blocked_pending_unknown', 'Pending or unknown fiscal operations block shift close', {
            status: 409,
            details: { checklist: result.checklist, blockerCount: result.blockerCount }
        });
    }
    return result;
}

const X_REPORT_RECONCILE_BATCH = 2;
// Longer than every provider call of one X-report attempt; also the lease of a claimed row.
const X_REPORT_STALE_SUBMIT_MS = 5 * 60 * 1000;
const X_REPORT_CLOCK_TOLERANCE_MS = 2 * 60 * 1000;
const X_REPORT_MATCH_WINDOW_MS = 10 * 60 * 1000;
// After a day the shift is over: stop asking, keep the honest "unknown" and allow a manual check.
const X_REPORT_LOOKUP_LIMIT_MS = 24 * 60 * 60 * 1000;

function sanitizeProviderError(error) {
    const code = String(error?.code || error?.name || 'checkbox_provider_error').slice(0, 120);
    const message = String(error?.message || code)
        .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[redacted]')
        .replace(/(token|secret|password|pin|api[_-]?key|authorization)(["'\s:=]+)([^"'\s,}]+)/gi, '$1$2[redacted]')
        .slice(0, 1000);
    return {
        code,
        message,
        unknown: error?.unknown === true || error?.name === 'AbortError' || /timeout|aborted|network|fetch|econn|socket/i.test(`${code} ${message}`),
        retryable: error?.retryable === true
    };
}

function createXReportProvider(row = {}, env = process.env) {
    const runtimeConfig = loadCheckboxRuntimeConfig({
        env,
        credentialRef: row.cashier_credential_ref,
        licenseRef: row.register_credential_ref,
        expectedIsTest: normalizeBoolean(row.expected_is_test)
    });
    return createProviderFromConfig(runtimeConfig);
}

function xReportProviderInput(row = {}) {
    return {
        providerOperationId: row.provider_request_uuid,
        providerShiftId: row.provider_shift_id,
        providerRegisterId: row.provider_register_id,
        providerCashierId: row.provider_cashier_id,
        providerOrganizationId: row.provider_organization_id,
        fiscalOperation: {
            id: row.id,
            fiscal_operation_id: row.id,
            fiscal_profile_id: row.fiscal_profile_id,
            fiscal_register_id: row.fiscal_register_id,
            fiscal_shift_id: row.fiscal_shift_id,
            provider_shift_id: row.provider_shift_id,
            provider_register_id: row.provider_register_id,
            provider_cashier_id: row.provider_cashier_id,
            provider_organization_id: row.provider_organization_id
        }
    };
}

function projectXReportRequest(row = {}) {
    const provider = safeJsonObject(row.provider_snapshot);
    const report = safeJsonObject(provider.report || provider);
    return {
        requestId: row.id == null ? null : Number(row.id),
        fiscalShiftId: row.fiscal_shift_id == null ? null : Number(row.fiscal_shift_id),
        status: row.status || null,
        providerReportId: row.provider_report_id || null,
        report: row.provider_report_id ? {
            id: row.provider_report_id,
            fiscalCode: report.fiscalCode || report.fiscal_code || null,
            serial: report.serial || null,
            isZReport: report.isZReport === true || report.is_z_report === true,
            createdAt: report.createdAt || report.created_at || null,
            fiscalDate: report.fiscalDate || report.fiscal_date || null
        } : null,
        lastErrorCode: row.last_error_code || null,
        lastErrorMessage: row.last_error_message || null,
        externalStage: row.external_stage || null,
        attemptedAt: row.attempted_at || null,
        submittedAt: row.submitted_at || null,
        completedAt: row.completed_at || null,
        nextReconcileAt: row.next_reconcile_at || null,
        createdAt: row.created_at || null,
        updatedAt: row.updated_at || null,
        documentAvailable: Boolean(row.provider_report_id)
    };
}

function officialZReportFromShift(shift = {}) {
    const snapshot = safeJsonObject(shift.provider_snapshot);
    const closeResult = safeJsonObject(snapshot.close_result || snapshot.closeResult);
    const report = safeJsonObject(closeResult.zReport || closeResult.z_report || snapshot.zReport || snapshot.z_report);
    const reportId = String(report.id || report.report_id || '').trim();
    if (!reportId) return null;
    return {
        id: reportId,
        fiscalCode: report.fiscalCode || report.fiscal_code || null,
        serial: report.serial || null,
        isZReport: true,
        createdAt: report.createdAt || report.created_at || null,
        fiscalDate: report.fiscalDate || report.fiscal_date || null
    };
}

async function loadLatestXReportRequest(client, { user, shiftId } = {}) {
    const shift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.audit.view' });
    const result = await client.query(
        `SELECT *
           FROM fiscal_x_report_requests
          WHERE fiscal_profile_id = $1
            AND fiscal_shift_id = $2
          ORDER BY id DESC
          LIMIT 1`,
        [shift.fiscal_profile_id, shift.id]
    );
    return { shift, row: result.rows[0] || null };
}

function isUnresolvedXReport(row = {}) {
    return ['submitting', 'unknown'].includes(String(row?.status || '').trim());
}

function timestampMs(value) {
    if (!value) return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
}

// Checkbox gives no request reference on a report, so the match has to be proven by the
// shift, the report type, the time of our POST and the reports other requests already own.
function matchXReportForRequest(row, reports = [], { knownReportIds = [] } = {}) {
    const submittedAt = timestampMs(row.submitted_at);
    if (submittedAt == null) return null;
    const known = new Set(knownReportIds.map(String));
    const candidates = reports
        .filter(report => report?.id
            && report.shiftId === row.provider_shift_id
            && report.isZReport === false
            && !known.has(String(report.id)))
        .map(report => ({ report, createdAt: timestampMs(report.createdAt) }))
        .filter(({ createdAt }) => createdAt != null
            && createdAt >= submittedAt - X_REPORT_CLOCK_TOLERANCE_MS
            && createdAt <= submittedAt + X_REPORT_MATCH_WINDOW_MS)
        .sort((left, right) => left.createdAt - right.createdAt);
    return candidates[0]?.report || null;
}

function xReportRetryDelayMs(row, { now = Date.now(), failed = false } = {}) {
    const age = now - (timestampMs(row.submitted_at) ?? now);
    if (age >= 2 * 60 * 60 * 1000) return 60 * 60 * 1000;
    if (age >= 15 * 60 * 1000) return 10 * 60 * 1000;
    return (failed ? 5 : 2) * 60 * 1000;
}

async function findXReportAtProvider(row, { env, providerFactory }) {
    const provider = providerFactory(row, env);
    if (row.provider_report_id) {
        const lookup = await provider.lookupReport({
            ...xReportProviderInput(row),
            reportId: row.provider_report_id,
            expectedIsZReport: false
        });
        return lookup.found ? lookup.report : null;
    }
    const known = await withTransaction(client => client.query(
        `SELECT provider_report_id
           FROM fiscal_x_report_requests
          WHERE provider = 'checkbox'
            AND provider_shift_id = $1
            AND id <> $2
            AND provider_report_id IS NOT NULL`,
        [row.provider_shift_id, row.id]
    ));
    const search = await provider.searchReports({
        ...xReportProviderInput(row),
        expectedIsZReport: false,
        query: {
            'shift_id[]': [row.provider_shift_id],
            is_z_report: false,
            desc: true,
            limit: 20
        }
    });
    return matchXReportForRequest(row, search.reports, {
        knownReportIds: known.rows.map(item => item.provider_report_id)
    });
}

async function updateUnresolvedXReport(row, assignments, params = []) {
    return withTransaction(async client => {
        const result = await client.query(
            `UPDATE fiscal_x_report_requests
                SET ${assignments}
              WHERE id = $1
                AND status IN ('submitting', 'unknown')
              RETURNING *`,
            [row.id, ...params]
        );
        if (result.rows[0]) return result.rows[0];
        const current = await client.query('SELECT * FROM fiscal_x_report_requests WHERE id = $1', [row.id]);
        return current.rows[0] || row;
    });
}

// Lookup only: this path never sends a new X-report to Checkbox.
async function reconcileXReportRow({ row, env = process.env, now = Date.now(), providerFactory = createXReportProvider } = {}) {
    if (!isUnresolvedXReport(row)) return row;
    if (!row.submitted_at) {
        // submitted_at is committed before the provider POST, so nothing reached Checkbox.
        // Hand the request back: the cashier's next click with the same key sends it once.
        const attemptedAt = timestampMs(row.attempted_at);
        if (row.status === 'submitting' && attemptedAt != null && now - attemptedAt < X_REPORT_STALE_SUBMIT_MS) return row;
        return updateUnresolvedXReport(row, `status = 'pending',
                    external_stage = 'created',
                    attempted_at = NULL,
                    next_reconcile_at = NULL`);
    }
    try {
        const report = await findXReportAtProvider(row, { env, providerFactory });
        if (report?.id) {
            return await updateUnresolvedXReport(row, `status = 'succeeded',
                    provider_report_id = $2,
                    provider_snapshot = $3::jsonb,
                    last_error_code = NULL,
                    last_error_message = NULL,
                    external_stage = 'report_confirmed',
                    completed_at = COALESCE(completed_at, NOW()),
                    next_reconcile_at = NULL`, [report.id, JSON.stringify({ report })]);
        }
        const exhausted = now - timestampMs(row.submitted_at) >= X_REPORT_LOOKUP_LIMIT_MS;
        return await updateUnresolvedXReport(row, `status = 'unknown',
                    external_stage = $2,
                    next_reconcile_at = $3`, [
            exhausted ? 'report_search_exhausted' : 'report_search_no_match',
            exhausted ? null : new Date(now + xReportRetryDelayMs(row, { now }))
        ]);
    } catch (error) {
        const info = sanitizeProviderError(error);
        const exhausted = now - timestampMs(row.submitted_at) >= X_REPORT_LOOKUP_LIMIT_MS;
        return updateUnresolvedXReport(row, `status = 'unknown',
                    last_error_code = $2,
                    last_error_message = $3,
                    external_stage = $4,
                    next_reconcile_at = $5`, [
            info.code,
            info.message,
            exhausted ? 'report_search_exhausted' : 'report_reconcile_failed',
            exhausted ? null : new Date(now + xReportRetryDelayMs(row, { now, failed: true }))
        ]);
    }
}

async function claimDueXReportRequests({ limit = X_REPORT_RECONCILE_BATCH } = {}) {
    return withTransaction(async client => {
        const result = await client.query(
            `WITH due AS (
                 SELECT request.id
                   FROM fiscal_x_report_requests request
                   JOIN fiscal_registers register
                     ON register.id = request.fiscal_register_id
                    AND register.fiscal_profile_id = request.fiscal_profile_id
                  WHERE request.provider = 'checkbox'
                    AND register.status = 'active'
                    AND register.feature_enabled = TRUE
                    AND request.status IN ('submitting', 'unknown')
                    AND (
                        request.next_reconcile_at <= NOW()
                        OR (
                            request.status = 'submitting'
                            AND request.next_reconcile_at IS NULL
                            AND request.updated_at <= NOW() - ($2::int * INTERVAL '1 millisecond')
                        )
                    )
                  ORDER BY COALESCE(request.submitted_at, request.created_at), request.id
                  LIMIT $1
                  FOR UPDATE OF request SKIP LOCKED
             )
             UPDATE fiscal_x_report_requests request
                SET next_reconcile_at = NOW() + ($2::int * INTERVAL '1 millisecond')
               FROM due
              WHERE request.id = due.id
              RETURNING request.*`,
            [limit, X_REPORT_STALE_SUBMIT_MS]
        );
        return result.rows;
    });
}

async function reconcileDueXReports({
    env = process.env,
    limit = X_REPORT_RECONCILE_BATCH,
    providerFactory = createXReportProvider
} = {}) {
    const summary = { checked: 0, confirmed: 0, waiting: 0, returned: 0 };
    if (!isCheckboxIntegrationEnabled(env)) return summary;
    const rows = await claimDueXReportRequests({ limit });
    for (const row of rows) {
        const updated = await reconcileXReportRow({ row, env, providerFactory });
        summary.checked += 1;
        if (updated.status === 'succeeded') summary.confirmed += 1;
        else if (updated.status === 'pending') summary.returned += 1;
        else summary.waiting += 1;
    }
    return summary;
}

async function createXReport({ user, shiftId, idempotencyKey, env = process.env, providerFactory = createXReportProvider } = {}) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');

    const prepared = await withTransaction(async client => {
        const shift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.shift.close' });
        if (shift.status !== 'open' || String(shift.lifecycle_stage || '').trim().toUpperCase() !== 'OPENED') {
            throw new CashierOperationsError('shift_not_open', 'Only an opened shift can produce an X-report', { status: 409 });
        }
        if (!shift.provider_shift_id) {
            throw new CashierOperationsError('provider_shift_id_missing', 'Provider shift id is required before X-report', { status: 409 });
        }
        const binding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalRegisterId: shift.fiscal_register_id,
            forUpdate: true
        });
        assertBindingAllowsAction(binding, 'fiscal.shift.close');
        const { fiscalConfig } = await loadImmutableProviderConfiguration(client, {
            user,
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalLocationId: shift.fiscal_location_id,
            fiscalRegisterId: shift.fiscal_register_id,
            crmProfileKey: shift.crm_profile_key,
            env
        });
        const existing = await client.query(
            `SELECT *
               FROM fiscal_x_report_requests
              WHERE fiscal_profile_id = $1
                AND idempotency_key = $2
              FOR UPDATE`,
            [shift.fiscal_profile_id, key]
        );
        if (existing.rows[0]) {
            const row = existing.rows[0];
            if (Number(row.fiscal_shift_id) !== Number(shift.id)
                || Number(row.requested_by_user_id) !== Number(user?.id)) {
                throw new CashierOperationsError('x_report_idempotency_conflict', 'Same X-report idempotency key was used for a different shift or cashier', { status: 409 });
            }
            return {
                row,
                replayed: true,
                shouldSubmit: (
                    row.status === 'pending'
                    && String(row.external_stage || '') === 'created'
                    && !row.attempted_at
                ) || (
                    row.status === 'submitting'
                    && String(row.external_stage || '') === 'x_report_submit'
                    && !row.submitted_at
                )
            };
        }
        const providerRequestUuid = crypto.randomUUID();
        const insert = await client.query(
            `INSERT INTO fiscal_x_report_requests (
                 fiscal_profile_id, fiscal_location_id, fiscal_register_id, fiscal_shift_id,
                 fiscal_cashier_binding_id, requested_by_user_id, status, idempotency_key,
                 provider_request_uuid, provider_shift_id, provider_register_id, provider_cashier_id,
                 provider_organization_id, register_credential_ref, cashier_credential_ref, expected_is_test,
                 request_snapshot, external_stage
             )
             VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, 'created')
             RETURNING *`,
            [
                shift.fiscal_profile_id,
                shift.fiscal_location_id,
                shift.fiscal_register_id,
                shift.id,
                fiscalConfig.snapshot.fiscal_cashier_binding_id || binding.id,
                user?.id,
                key,
                providerRequestUuid,
                shift.provider_shift_id,
                fiscalConfig.snapshot.provider_register_id,
                fiscalConfig.snapshot.provider_cashier_id,
                fiscalConfig.snapshot.provider_organization_id,
                fiscalConfig.snapshot.register_credential_ref,
                fiscalConfig.snapshot.cashier_credential_ref,
                fiscalConfig.snapshot.expected_is_test,
                JSON.stringify({
                    provider_request_uuid: providerRequestUuid,
                    provider_context: fiscalConfig.snapshot,
                    fiscal_configuration_hash: fiscalConfig.hash,
                    external_stage: 'created'
                })
            ]
        );
        return { row: insert.rows[0], replayed: false, shouldSubmit: true };
    });

    if (!prepared.shouldSubmit) {
        return { replayed: prepared.replayed, xReport: projectXReportRequest(prepared.row) };
    }

    const submitting = await withTransaction(async client => {
        const result = await client.query(
            `UPDATE fiscal_x_report_requests
                SET status = 'submitting',
                    external_stage = 'x_report_submit',
                    attempted_at = COALESCE(attempted_at, NOW())
              WHERE id = $1
                AND status = 'pending'
              RETURNING *`,
            [prepared.row.id]
        );
        return result.rows[0] || prepared.row;
    });

    let finalRow = submitting;
    let report = null;
    let postClaimed = false;
    try {
        const provider = providerFactory(submitting, env);
        report = await provider.createXReport({
            ...xReportProviderInput(submitting),
            beforeExternalMutation: async () => {
                // The provider repeats this hook after a 401 on the same attempt.
                if (postClaimed) return;
                const claimed = await withTransaction(client => client.query(
                    `UPDATE fiscal_x_report_requests
                        SET external_stage = 'provider_post_started',
                            submitted_at = NOW()
                      WHERE id = $1
                        AND status = 'submitting'
                        AND submitted_at IS NULL
                      RETURNING id`,
                    [submitting.id]
                ));
                if (!claimed.rows[0]) {
                    throw new CashierOperationsError('x_report_submit_superseded', 'X-report is already being submitted by another request', { status: 409 });
                }
                postClaimed = true;
            }
        });
        finalRow = await withTransaction(async client => {
            const result = await client.query(
                `UPDATE fiscal_x_report_requests
                    SET status = 'succeeded',
                        provider_report_id = $2,
                        provider_snapshot = $3::jsonb,
                        last_error_code = NULL,
                        last_error_message = NULL,
                        external_stage = 'report_confirmed',
                        submitted_at = COALESCE(submitted_at, NOW()),
                        completed_at = NOW(),
                        next_reconcile_at = NULL
                  WHERE id = $1
                  RETURNING *`,
                [submitting.id, report.id, JSON.stringify({ report })]
            );
            return result.rows[0];
        });
    } catch (error) {
        const info = sanitizeProviderError(error);
        finalRow = await withTransaction(async client => {
            if (info.code === 'x_report_submit_superseded') {
                const current = await client.query('SELECT * FROM fiscal_x_report_requests WHERE id = $1', [submitting.id]);
                return current.rows[0] || submitting;
            }
            // A received report that could not be saved exists in Checkbox: look it up, never call it failed.
            const status = report || info.unknown || info.retryable ? 'unknown' : 'failed';
            const result = await client.query(
                `UPDATE fiscal_x_report_requests
                    SET status = $2::text,
                        last_error_code = $3,
                        last_error_message = $4,
                        external_stage = $5,
                        next_reconcile_at = CASE WHEN $2::text = 'unknown' THEN NOW() + INTERVAL '2 minutes' ELSE NULL END
                  WHERE id = $1
                  RETURNING *`,
                [
                    submitting.id,
                    status,
                    info.code,
                    info.message,
                    status === 'unknown' ? 'provider_post_unknown' : 'provider_post_failed'
                ]
            );
            return result.rows[0];
        });
    }

    return { replayed: prepared.replayed, xReport: projectXReportRequest(finalRow) };
}

async function getXReportStatus({ user, shiftId, refresh = false, env = process.env } = {}) {
    const { row } = await withTransaction(async client => {
        return loadLatestXReportRequest(client, { user, shiftId });
    });
    if (!row) return { xReport: null };
    if (!refresh || !['submitting', 'unknown'].includes(String(row.status || '').trim())) {
        return { xReport: projectXReportRequest(row) };
    }
    const reconciled = await reconcileXReportRow({ row, env });
    return { xReport: projectXReportRequest(reconciled) };
}

async function getXReportText({ user, shiftId, env = process.env } = {}) {
    const { row } = await withTransaction(async client => {
        return loadLatestXReportRequest(client, { user, shiftId });
    });
    if (!row || !row.provider_report_id || row.status !== 'succeeded') {
        throw new CashierOperationsError('x_report_document_unavailable', 'X-report document is not available yet', { status: 409 });
    }
    const provider = createXReportProvider(row, env);
    const text = await provider.getReportDocument({
        ...xReportProviderInput(row),
        reportId: row.provider_report_id,
        format: 'text',
        width: 42
    });
    return { reportId: row.provider_report_id, format: 'text', contentType: 'text/plain; charset=utf-8', body: String(text || '') };
}

async function getZReportText({ user, shiftId, env = process.env } = {}) {
    const { shift, operation } = await withTransaction(async client => {
        const loadedShift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.audit.view' });
        const zReport = officialZReportFromShift(loadedShift);
        if (!zReport?.id) {
            throw new CashierOperationsError('z_report_document_unavailable', 'Official Z-report document is not available yet', { status: 409 });
        }
        const operationResult = await client.query(
            `SELECT *
               FROM fiscal_operations
              WHERE id = $1
                AND fiscal_profile_id = $2
                AND operation_type = 'shift_close'
              LIMIT 1`,
            [loadedShift.close_operation_id, loadedShift.fiscal_profile_id]
        );
        if (!operationResult.rows[0]) {
            throw new CashierOperationsError('z_report_close_operation_missing', 'Shift close operation is unavailable for Z-report document', { status: 409 });
        }
        return { shift: loadedShift, operation: operationResult.rows[0] };
    });
    const zReport = officialZReportFromShift(shift);
    const runtimeConfig = loadCheckboxRuntimeConfig({
        env,
        credentialRef: operation.cashier_credential_ref,
        licenseRef: operation.register_credential_ref,
        expectedIsTest: normalizeBoolean(operation.expected_is_test)
    });
    const provider = createProviderFromConfig(runtimeConfig);
    const text = await provider.getReportDocument({
        providerOperationId: zReport.id,
        providerShiftId: shift.provider_shift_id,
        providerRegisterId: operation.provider_register_id,
        providerCashierId: operation.provider_cashier_id,
        providerOrganizationId: operation.provider_organization_id,
        fiscalOperation: { ...operation, provider_shift_id: shift.provider_shift_id },
        reportId: zReport.id,
        format: 'text',
        width: 42
    });
    return { reportId: zReport.id, format: 'text', contentType: 'text/plain; charset=utf-8', body: String(text || '') };
}

async function autoCloseShift({ user, shiftId, body = {}, idempotencyKey, env = process.env }) {
    if (String(env[AUTO_CLOSE_FLAG] || '').toLowerCase() !== 'true') {
        throw new CashierOperationsError('auto_close_disabled', 'Fiscal auto-close is disabled by feature flag', { status: 403 });
    }
    return closeShift({ user, shiftId, body, idempotencyKey });
}

async function createFullRefund({ user, orderId, body = {}, idempotencyKey }) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new CashierOperationsError('idempotency_key_required', 'Idempotency-Key is required');
    const reason = requireReason(body.reason, 'refund_reason_required');

    const transactionResult = await withTransaction(async client => {
        const scoped = (await client.query('SELECT fiscal_profile_id, fiscal_register_id FROM payment_orders WHERE id=$1',
            [normalizePositiveId(orderId, 'payment_order_required')])).rows[0];
        if (!scoped) throw new CashierOperationsError('paid_order_receipt_not_found', 'Paid fiscalized order not found', { status: 404 });
        await lockFiscalRegister(client, scoped.fiscal_profile_id, scoped.fiscal_register_id);
        const orderResult = await client.query(
            `SELECT po.*, fr.id AS original_fiscal_receipt_id, fr.provider_receipt_id,
                    freg.fiscal_location_id, fp.crm_profile_key
               FROM payment_orders po
               JOIN fiscal_receipts fr
                 ON fr.payment_order_id = po.id
                AND fr.fiscal_profile_id = po.fiscal_profile_id
                AND fr.receipt_type = 'sale'
               JOIN fiscal_registers freg
                 ON freg.id = po.fiscal_register_id
                AND freg.fiscal_profile_id = po.fiscal_profile_id
               JOIN fiscal_profiles fp
                 ON fp.id = po.fiscal_profile_id
              WHERE po.id = $1
              FOR UPDATE OF po`,
            [normalizePositiveId(orderId, 'payment_order_required')]
        );
        const order = orderResult.rows[0];
        if (!order) throw new CashierOperationsError('paid_order_receipt_not_found', 'Paid fiscalized order not found', { status: 404 });
        if (!canUseAction(user, 'fiscal.refund')) {
            throw new FiscalAccessError('fiscal_capability_denied', 'User lacks the required payment/fiscal capability', { action: 'fiscal.refund' });
        }
        const shift = await assertOpenShift(client, {
            fiscalProfileId: order.fiscal_profile_id,
            fiscalRegisterId: order.fiscal_register_id
        });
        const refundBinding = await loadFiscalCashierBinding(client, {
            userId: user?.id,
            fiscalProfileId: order.fiscal_profile_id,
            fiscalRegisterId: order.fiscal_register_id,
            forUpdate: true
        });
        assertBindingAllowsAction(refundBinding, 'fiscal.refund');
        assertOpenShiftCashierBinding(shift, refundBinding);
        const { fiscalConfig } = await loadImmutableProviderConfiguration(client, {
            user,
            fiscalProfileId: order.fiscal_profile_id,
            fiscalLocationId: order.fiscal_location_id,
            fiscalRegisterId: order.fiscal_register_id,
            crmProfileKey: order.crm_profile_key
        });
        const providerRequestUuid = crypto.randomUUID();
        const refundMethod = order.payment_method === 'card_terminal' || order.payment_method === 'card_terminal_manual'
            ? 'card_terminal'
            : 'cash';
        if (refundMethod === 'card_terminal' && body.terminalRefundConfirmed !== true) {
            throw new CashierOperationsError('terminal_refund_confirmation_required', 'Card terminal refund must be confirmed before fiscal return', { status: 409 });
        }
        const terminalRefundReference = sanitizeOperatorReference(body.terminalRefundReference || body.terminal_refund_reference);
        const moneyStatus = 'refunded';
        const fiscalStatus = 'pending';
        await client.query('SAVEPOINT fiscal_refund_before_mutation');
        const refund = await client.query(
            `INSERT INTO payment_refunds (
                 fiscal_profile_id, fiscal_register_id, fiscal_shift_id, payment_order_id, fiscal_operation_id,
                 original_fiscal_receipt_id, refund_type, status, refund_method, money_refund_status, fiscal_refund_status,
                 reason, amount_minor, currency, idempotency_key, requested_by_user_id,
                 terminal_refund_reference, terminal_refund_confirmed_at, refund_snapshot
             )
             VALUES ($1, $2, $3, $4, NULL, $5, 'full', 'fiscal_return_pending', $6, $7, $8, $9, $10, 'UAH', $11, $12, $13, $14, $15::jsonb)
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING *`,
            [
                order.fiscal_profile_id,
                order.fiscal_register_id,
                shift.id,
                order.id,
                order.original_fiscal_receipt_id,
                refundMethod,
                moneyStatus,
                fiscalStatus,
                reason,
                order.total_amount_minor,
                `payment_refund:full:${key}`,
                user?.id || null,
                terminalRefundReference,
                moneyStatus === 'refunded' && order.payment_method === 'card_terminal' ? new Date() : null,
                JSON.stringify({
                    original_provider_receipt_id: order.provider_receipt_id,
                    provider_request_uuid: providerRequestUuid,
                    card_terminal_refund_confirmed: Boolean(body.terminalRefundConfirmed)
                })
            ]
        );
        if (!refund.rows.length) {
            const previous = (await client.query(
                `SELECT id, payment_order_id, refund_type, refund_method, reason, requested_by_user_id,
                        fiscal_operation_id, money_refund_status, fiscal_refund_status, refund_snapshot
                   FROM payment_refunds
                  WHERE idempotency_key = $1`,
                [`payment_refund:full:${key}`]
            )).rows[0];
            if (!previous
                || Number(previous.payment_order_id) !== Number(order.id)
                || previous.refund_method !== refundMethod
                || previous.reason !== reason
                || Number(previous.requested_by_user_id) !== Number(user?.id)) {
                throw new CashierOperationsError('refund_idempotency_conflict', 'Same refund idempotency key was used with different request data', { status: 409 });
            }
            return {
                replayed: true,
                refundId: Number(previous.id),
                fiscalOperationId: previous.fiscal_operation_id == null ? null : Number(previous.fiscal_operation_id),
                moneyRefundStatus: previous.money_refund_status,
                fiscalRefundStatus: previous.fiscal_refund_status,
                providerRequestUuid: safeJsonObject(previous.refund_snapshot).provider_request_uuid || null
            };
        }
        const operation = await client.query(
            `INSERT INTO fiscal_operations (
                 fiscal_profile_id, fiscal_register_id, payment_order_id, payment_refund_id, fiscal_shift_id, operation_type, status,
                 approval_required, server_approval_status, idempotency_key, provider, provider_operation_id, amount_minor, currency,
                 request_snapshot, initiated_by_user_id,
                 provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
                 register_credential_ref, cashier_credential_ref, expected_is_test, fiscal_configuration_hash,
                 fiscal_location_id, external_stage
             )
             VALUES ($1, $2, $3, $4, $5, 'return', 'blocked', TRUE, 'required', $6, 'checkbox', $7, $8, 'UAH', $9::jsonb, $10,
                     $11, $12, $13, $14, $15, $16, $17, $18, $19, 'auth')
             RETURNING *`,
            [
                order.fiscal_profile_id,
                order.fiscal_register_id,
                order.id,
                refund.rows[0].id,
                shift.id,
                `fiscal_operation:return:${refund.rows[0].id}`,
                providerRequestUuid,
                order.total_amount_minor,
                JSON.stringify({
                    reason,
                    original_fiscal_receipt_id: Number(order.original_fiscal_receipt_id),
                    original_provider_receipt_id: order.provider_receipt_id,
                    provider_request_uuid: providerRequestUuid,
                    external_stage: 'auth',
                    fiscal_configuration_hash: fiscalConfig.hash,
                    provider_context: fiscalConfig.snapshot
                }),
                user?.id || null,
                fiscalConfig.snapshot.provider_organization_id,
                fiscalConfig.snapshot.provider_outlet_id,
                fiscalConfig.snapshot.provider_register_id,
                fiscalConfig.snapshot.provider_cashier_id,
                fiscalConfig.snapshot.register_credential_ref,
                fiscalConfig.snapshot.cashier_credential_ref,
                fiscalConfig.snapshot.expected_is_test,
                fiscalConfig.hash,
                fiscalConfig.snapshot.fiscal_location_id
            ]
        );
        const approvalResult = await approveFiscalAction({
            actor: user,
            binding: refundBinding,
            operation: operation.rows[0],
            actionType: 'fiscal.refund',
            providedPin: body.pin || body.actionPin || body.action_pin,
            context: { refund_id: Number(refund.rows[0].id), idempotency_key: key }
        });
        if (!approvalResult.ok) {
            await client.query('ROLLBACK TO SAVEPOINT fiscal_refund_before_mutation');
            await persistApprovalPinResult(client, {
                fiscalProfileId: order.fiscal_profile_id,
                actorUserId: user?.id,
                binding: refundBinding,
                result: approvalResult
            });
            return { pinFailureCode: approvalResult.code };
        }
        await persistApprovalPinResult(client, { fiscalProfileId: order.fiscal_profile_id, actorUserId: user?.id, binding: refundBinding, result: approvalResult });
        const approval = await insertAndConsumeApproval(client, {
            approvalResult,
            operation: operation.rows[0],
            actionType: 'fiscal.refund',
            actorUserId: user?.id
        });
        await client.query(
            `UPDATE fiscal_operations
                SET status = 'pending',
                    approval_id = $2,
                    approved_by_user_id = $3,
                    server_approval_status = 'consumed'
              WHERE id = $1`,
            [operation.rows[0].id, approval.id, user?.id || null]
        );
        await client.query(
            `UPDATE payment_refunds
                SET fiscal_operation_id = $2,
                    approved_by_user_id = $3,
                    approved_at = NOW()
              WHERE id = $1`,
            [refund.rows[0].id, operation.rows[0].id, user?.id || null]
        );
        await insertOutboxJob(client, {
            fiscalProfileId: order.fiscal_profile_id,
            fiscalOperationId: operation.rows[0].id,
            paymentOrderId: order.id,
            jobType: 'receipt_return',
            idempotencyKey: `payment_outbox:receipt_return:${refund.rows[0].id}`,
            payload: { provider: 'checkbox', provider_request_uuid: providerRequestUuid, original_fiscal_receipt_id: Number(order.original_fiscal_receipt_id), external_stage: 'auth' }
        });
        return {
            replayed: false,
            refundId: Number(refund.rows[0].id),
            fiscalOperationId: Number(operation.rows[0].id),
            moneyRefundStatus: moneyStatus,
            fiscalRefundStatus: fiscalStatus,
            providerRequestUuid
        };
    });
    if (transactionResult.pinFailureCode) {
        throw new FiscalApprovalError(transactionResult.pinFailureCode, transactionResult.pinFailureCode);
    }
    return transactionResult;
}

async function enrollFiscalActionPin({
    user,
    bindingId,
    body = {},
    routeOptionId = null,
    businessContext = null,
    routeResolver = resolveFiscalSaleRoute,
    withTransactionFn = withTransaction
} = {}) {
    const canConfigure = canUseAction(user, 'fiscal.configure');
    const canManageTestPin = canUseAction(user, 'fiscal.test.pin.manage');
    if (!canConfigure && !canManageTestPin) throw new FiscalAccessError('fiscal_capability_denied', 'User lacks the required payment/fiscal capability', { action: 'fiscal.test.pin.manage' });
    const normalizedBindingId = normalizePositiveId(bindingId, 'fiscal_binding_required');
    const rawPin = body.actionPin || body.action_pin || body.pin;
    if (rawPin === undefined || rawPin === null || String(rawPin).trim() === '') {
        throw new FiscalApprovalError('action_pin_required', 'Action PIN is required');
    }
    return withTransactionFn(async client => {
        const routeBody = {
            ...body,
            routeOptionId: routeOptionId ?? body.routeOptionId ?? body.route_option_id,
            businessContext: businessContext ?? body.businessContext ?? body.business_context
        };
        const routeInput = serviceOutRouteInput(routeBody);
        let route = null;
        if (routeInput.provided) {
            if (!routeInput.routeOptionId || !routeInput.businessContext) {
                throw new CashierOperationsError('fiscal_route_option_required', 'Business context and route option are required', { status: 422 });
            }
            route = await routeResolver({
                client,
                user,
                routeOptionId: routeInput.routeOptionId,
                businessContext: routeInput.businessContext, allowTestPinManage: canManageTestPin
            });
            if (canConfigure) requireBusinessContextAccess(user, route.businessContext, 'fiscal.configure');
            else { assertTestPinRouteScope(route); requireBusinessContextAccess(user, route.businessContext, 'fiscal.test.pin.manage'); }
        } else if (!canConfigure) {
            throw new CashierOperationsError('fiscal_route_option_required', 'Business context and route option are required', { status: 422 });
        }
        const result = await client.query(
            `SELECT b.*, fp.crm_profile_key, fr.register_alias
               FROM fiscal_cashier_bindings b
               JOIN fiscal_profiles fp
                 ON fp.id = b.fiscal_profile_id
               JOIN fiscal_registers fr
                 ON fr.id = b.fiscal_register_id
                AND fr.fiscal_profile_id = b.fiscal_profile_id
              WHERE b.id = $1
                ${route ? 'AND b.fiscal_profile_id = $2 AND b.fiscal_location_id = $3 AND b.fiscal_register_id = $4' : ''}
              FOR UPDATE OF b`,
            route
                ? [normalizedBindingId, route.mapping.fiscal_profile_id, route.mapping.fiscal_location_id, route.mapping.fiscal_register_id]
                : [normalizedBindingId]
        );
        const binding = result.rows[0];
        if (!binding) {
            throw new CashierOperationsError('fiscal_binding_not_found', 'Fiscal cashier binding not found', { status: 404 });
        }
        if (!canConfigure && binding.status !== 'active') throw new CashierOperationsError('fiscal_binding_not_found', 'Fiscal cashier binding not found', { status: 404 });
        if (Number(binding.user_id) === Number(user?.id)) {
            throw new FiscalApprovalError('action_pin_self_enrollment_denied', 'Fiscal action PIN must be enrolled by a different authorized actor');
        }
        const hash = await createActionPinHash(rawPin);
        await client.query(
            `UPDATE fiscal_cashier_bindings
                SET action_pin_hash = $2,
                    action_pin_set_at = NOW(),
                    action_pin_updated_by_user_id = $3,
                    pin_failed_attempts = 0,
                    pin_last_failed_at = NULL,
                    pin_locked_until = NULL,
                    pin_last_verified_at = NULL
              WHERE id = $1`,
            [binding.id, hash, user?.id || null]
        );
        await insertAudit(client, {
            fiscalProfileId: binding.fiscal_profile_id,
            actorUserId: user?.id,
            eventType: 'fiscal_action_pin_enrolled',
            entityTable: 'fiscal_cashier_bindings',
            entityId: binding.id,
            idempotencyKey: `fiscal_action_pin_enrolled:${binding.id}:${Date.now()}`,
            afterSnapshot: {
                binding_id: Number(binding.id),
                target_user_id: Number(binding.user_id),
                crm_profile_key: binding.crm_profile_key,
                register_alias: binding.register_alias
            }
        });
        return {
            bindingId: Number(binding.id),
            targetUserId: Number(binding.user_id),
            fiscalProfileId: Number(binding.fiscal_profile_id),
            fiscalRegisterId: Number(binding.fiscal_register_id),
            pinEnrolled: true
        };
    });
}

async function verifyOwnFiscalActionPin({
    user,
    bindingId,
    body = {},
    routeOptionId = null,
    businessContext = null,
    routeResolver = resolveFiscalSaleRoute,
    withTransactionFn = withTransaction,
    pinEvaluator = evaluatePinChallenge,
    persistPinResult = persistApprovalPinResult
} = {}) {
    if (!user?.id) throw new FiscalAccessError('fiscal_authentication_required', 'Authenticated user is required');
    const normalizedBindingId = normalizePositiveId(bindingId, 'fiscal_binding_required');
    const rawPin = body.actionPin || body.action_pin || body.pin;
    if (rawPin === undefined || rawPin === null || String(rawPin).trim() === '') throw new FiscalApprovalError('action_pin_required', 'Action PIN is required');
    const verification = await withTransactionFn(async client => {
        const routeInput = serviceOutRouteInput({ ...body, routeOptionId: routeOptionId ?? body.routeOptionId ?? body.route_option_id, businessContext: businessContext ?? body.businessContext ?? body.business_context });
        if (!routeInput.routeOptionId || !routeInput.businessContext) throw new CashierOperationsError('fiscal_route_option_required', 'Business context and route option are required', { status: 422 });
        const route = await routeResolver({ client, user, routeOptionId: routeInput.routeOptionId, businessContext: routeInput.businessContext, canUseActionFn: (actor, action) => action === 'fiscal.test.pin.manage' || canUseAction(actor, action), allowTestPinManage: true });
        assertTestPinRouteScope(route);
        requireBusinessContextAccess(user, route.businessContext, 'payments.view');
        const result = await client.query(`SELECT b.*, fp.crm_profile_key, fr.register_alias FROM fiscal_cashier_bindings b JOIN fiscal_profiles fp ON fp.id = b.fiscal_profile_id JOIN fiscal_registers fr ON fr.id = b.fiscal_register_id AND fr.fiscal_profile_id = b.fiscal_profile_id WHERE b.id = $1 AND b.user_id = $2 AND b.fiscal_profile_id = $3 AND b.fiscal_location_id = $4 AND b.fiscal_register_id = $5 AND b.provider = 'checkbox' AND b.status = 'active' FOR UPDATE OF b`, [normalizedBindingId, user.id, route.mapping.fiscal_profile_id, route.mapping.fiscal_location_id, route.mapping.fiscal_register_id]);
        const binding = result.rows[0];
        if (!binding) throw new CashierOperationsError('fiscal_binding_not_found', 'Fiscal cashier binding not found', { status: 404 });
        const pinResult = await pinEvaluator({ binding, providedPin: rawPin });
        await persistPinResult(client, { fiscalProfileId: binding.fiscal_profile_id, actorUserId: user.id, binding, result: pinResult });
        if (!pinResult.ok) return { pinFailureCode: pinResult.code };
        return { bindingId: Number(binding.id), verified: true, pinLockedUntil: null, failedAttempts: 0 };
    });
    // Commit the challenge counter and audit before returning the controlled rejection.
    if (verification.pinFailureCode) throw new FiscalApprovalError(verification.pinFailureCode, verification.pinFailureCode);
    return verification;
}

async function getOperationalReport({ user, shiftId }) {
    return withTransaction(async client => {
        const shift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.audit.view' });
        const checklist = await buildCloseChecklist(client, shift);
        let latestX = { rows: [] };
        let xReportSchemaReady = true;
        try {
            latestX = await client.query(
                `SELECT *
                   FROM fiscal_x_report_requests
                  WHERE fiscal_profile_id = $1
                    AND fiscal_shift_id = $2
                  ORDER BY id DESC
                  LIMIT 1`,
                [shift.fiscal_profile_id, shift.id]
            );
        } catch (error) {
            if (error?.code !== '42P01') throw error;
            xReportSchemaReady = false;
        }
        const lastReconciliation = await client.query(
            `SELECT *
               FROM fiscal_reconciliation_revisions
              WHERE fiscal_profile_id = $1
                AND fiscal_shift_id = $2
              ORDER BY revision_number DESC
              LIMIT 1`,
            [shift.fiscal_profile_id, shift.id]
        );
        const zReport = officialZReportFromShift(shift);
        return {
            fiscalShiftId: Number(shift.id),
            internalReportLabel: 'Internal operational report',
            officialZReport: Boolean(zReport),
            zReport,
            xReportSchemaReady,
            xReport: latestX.rows[0] ? projectXReportRequest(latestX.rows[0]) : null,
            checkboxZDocumentUrl: safeCheckboxArtifactUrl('https://api.checkbox.ua', shift.provider_snapshot?.z_report_url || shift.provider_snapshot?.document_url || null),
            checklist,
            cashCount: projectCashCount(shift),
            lastReconciliation: lastReconciliation.rows[0] || null
        };
    });
}

/** What the drawer held when the previous shift was counted: a hint for the cashier, never applied by itself. */
async function loadSuggestedOpeningCash(client, shift) {
    if (!shift || !OPEN_SHIFT_STATUSES.includes(shift.status) || recordedOpeningCashMinor(shift) != null) return null;
    const previous = await client.query(
        `SELECT provider_snapshot->'cash_count'->>'actual_minor' AS amount_minor
           FROM fiscal_shifts
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND id < $3
            AND status = 'closed'
          ORDER BY id DESC
          LIMIT 1`,
        [shift.fiscal_profile_id, shift.fiscal_register_id, shift.id]
    );
    return previous.rows[0]?.amount_minor ?? null;
}

/** Records the change money left in the drawer. It is a CRM note: nothing is sent to Checkbox. */
async function recordOpeningCash({ user, shiftId, body = {} }) {
    const amount = cashMinor(body?.amountMinor, 'opening_cash_invalid').toString();
    return withTransaction(async client => {
        const shift = await loadShiftForUserAction(client, { user, shiftId, action: 'fiscal.shift.close' });
        if (!OPEN_SHIFT_STATUSES.includes(shift.status)) {
            throw new CashierOperationsError('opening_cash_shift_not_open', 'Opening cash can be recorded only while the shift is open', { status: 409 });
        }
        const before = recordedOpeningCashMinor(shift)?.toString() ?? null;
        if (before !== amount) {
            const recordedAt = new Date().toISOString();
            await client.query(
                `UPDATE fiscal_shifts
                    SET provider_snapshot = provider_snapshot || $2::jsonb,
                        updated_at = NOW()
                  WHERE id = $1`,
                [shift.id, JSON.stringify({
                    opening_cash: { amount_minor: amount, recorded_by_user_id: user?.id || null, recorded_at: recordedAt }
                })]
            );
            await insertAudit(client, {
                fiscalProfileId: shift.fiscal_profile_id,
                actorUserId: user?.id || null,
                eventType: 'shift_opening_cash_recorded',
                entityTable: 'fiscal_shifts',
                entityId: shift.id,
                idempotencyKey: `shift_opening_cash:${shift.id}:${crypto.randomUUID()}`,
                beforeSnapshot: { opening_cash_minor: before },
                afterSnapshot: { opening_cash_minor: amount }
            });
        }
        return { fiscalShiftId: Number(shift.id), openingCashMinor: amount };
    });
}

function cashierOperationsErrorResponse(error) {
    if (error instanceof TestDrainError || error instanceof ShiftCashError || error instanceof CashierOperationsError || error instanceof FiscalAccessError || error instanceof FiscalApprovalError
        || error?.name === 'FiscalSaleRouteError') {
        return {
            status: error.status || 400,
            body: { success: false, error: error.code, message: error.message, details: error.details || {} }
        };
    }
    return { status: 500, body: { success: false, error: 'cashier_operations_failed', message: 'Cashier operation failed' } };
}

module.exports = {
    AUTO_CLOSE_FLAG,
    CashierOperationsError,
    applyPhase1CloseReadiness,
    ensureOpenShiftForSale,
    integrationOwnerMatchesUser,
    loadPilotRegisterState,
    resolvePhase1CloseAvailability,
    createServiceIn,
    createServiceOutRequest,
    approveServiceOut,
    listServiceOutRequests,
    getServiceOutRequest,
    recoverServiceOutRequest,
    cancelServiceOutRequest,
    projectServiceOutOperation,
    assertServiceOutMutationRuntimeEnabled,
    createReconciliationRevision,
    closeShift,
    createXReport,
    matchXReportForRequest,
    reconcileDueXReports,
    getXReportStatus,
    getXReportText,
    getZReportText,
    autoCloseShift,
    createFullRefund,
    enrollFiscalActionPin,
    verifyOwnFiscalActionPin,
    getOperationalReport,
    buildCloseChecklist,
    recordOpeningCash,
    cashierOperationsErrorResponse
};
