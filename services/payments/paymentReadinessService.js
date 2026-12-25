'use strict';

const crypto = require('node:crypto');
const { TestDrainError, loadActiveTestDrain } = require('./testDrainGate');
const { ShiftCashError, parseCloseCashCount, resolveCloseCashCount } = require('./shiftCash');
const { pool } = require('../../db');
const {
    assertFiscalCashierBindingCapability,
    authorizeFiscalAction,
    authorizeFiscalActorAction,
    loadFiscalCashierBinding,
    FiscalAccessError
} = require('./fiscalAccess');
const {
    describeCheckboxRuntimeEnvGaps,
    isCheckboxIntegrationEnabled,
    isCheckboxPaymentAcceptanceEnabled,
    loadCheckboxRuntimeConfig
} = require('../checkbox/config');
const {
    CheckboxClientError,
    redactCheckboxDiagnostics
} = require('../checkbox/errors');
const {
    OPEN_SHIFT_STATUS,
    classifyShiftStatus,
    createProviderFromConfig,
    getCurrentShiftWithAbsenceProof,
    normalizeShiftResponse
} = require('../checkbox/provider');
const { requestPaymentOutboxWakeup } = require('./paymentOutboxWakeup');
const { countFiscalShiftCloseBlockers } = require('./shiftCloseBlockers');
const { requeueStoppedShiftClose } = require('./shiftCloseRetry');
const { hasShiftStoppedTakingSales, isShiftFromPreviousDay } = require('./shiftDay');
const {
    CLOSED_SHIFT_PRE_SUBMIT_ERROR_CODE,
    guardPaidPreSubmitSalesForClosedShift
} = require('./closedShiftSaleGuard');
const { publishInTransaction } = require('../eventBus');
const { normalizeKnownBusinessContext } = require('../businessContext');

const PILOT_CRM_PROFILE_KEY = 'event_genix';
const PILOT_LOCATION_ALIAS = 'park';
const PILOT_REGISTER_ALIAS = 'middle';
const READINESS_TTL_MS = 60 * 1000;
const PROBE_TIMEOUT_MS = 8 * 1000;
const READINESS_PROBE_IN_FLIGHT = new Map();
let READINESS_SCHEDULER_IN_FLIGHT = null;
const UNRESOLVED_FISCAL_STATUSES = Object.freeze(['pending', 'unknown', 'failed', 'validating', 'ready_to_send', 'sending', 'blocked']);
const TERMINAL_FAILURE_FISCAL_STATUSES = new Set(['blocked', 'validation_failed']);

class PaymentReadinessError extends Error {
    constructor(code, message, { status = 400, details = null } = {}) {
        super(message || code);
        this.name = 'PaymentReadinessError';
        this.code = code;
        this.status = status;
        this.statusCode = status;
        this.details = details;
    }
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

function normalizeBoolean(value) {
    if (typeof value === 'boolean') return value;
    const text = String(value || '').trim().toLowerCase();
    if (!text) return null;
    if (['1', 'true', 'yes', 'on'].includes(text)) return true;
    if (['0', 'false', 'no', 'off'].includes(text)) return false;
    return null;
}

function fiscalCredentialRefs(mapping = {}, binding = {}) {
    const registerCredentialRef = String(mapping?.provider_license_ref ?? '').trim() || null;
    const cashierCredentialRef = String(binding?.provider_cashier_login_ref ?? '').trim() || null;
    const missing = [];
    if (!registerCredentialRef) missing.push('register_credential_ref');
    if (!cashierCredentialRef) missing.push('cashier_credential_ref');
    return { registerCredentialRef, cashierCredentialRef, missing };
}

function assertCompleteFiscalCredentialRefs(mapping = {}, binding = {}) {
    const refs = fiscalCredentialRefs(mapping, binding);
    if (refs.missing.length) {
        throw new PaymentReadinessError(
            'fiscal_context_incomplete',
            'Checkbox credential references are incomplete',
            { status: 409, details: { missing: refs.missing } }
        );
    }
    return refs;
}

function normalizeReadinessTender(value) {
    const tender = String(value || '').trim().toLowerCase();
    if (!tender) return null;
    if (tender === 'cash') return 'cash';
    if (['card_terminal', 'card_terminal_manual'].includes(tender)) return 'card_terminal_manual';
    throw new PaymentReadinessError('payment_tender_unsupported', 'Unsupported tender for Checkbox readiness', {
        status: 422,
        details: { tender }
    });
}

function resolveUnreportedPaymentPermissionPolicy({ env = process.env, expectedIsTest = null } = {}) {
    const requested = normalizeBoolean(env?.CHECKBOX_TEST_ALLOW_UNREPORTED_PAYMENT_PERMISSIONS) === true;
    return {
        requested,
        allowed: requested && expectedIsTest === true
    };
}

function paymentPermissionSnapshotDetails(result = {}, requiredTender = null) {
    const permissions = result?.permissions && typeof result.permissions === 'object'
        ? result.permissions
        : {};
    const listedUnreported = Array.isArray(permissions.unreported)
        ? permissions.unreported.map(value => String(value || '').trim()).filter(Boolean)
        : [];
    const tender = normalizeReadinessTender(requiredTender);
    const required = tender === 'cash'
        ? ['sales', 'cash_payment']
        : tender === 'card_terminal_manual'
            ? ['sales', 'card_payment']
            : [];
    const statusByKey = {
        sales: permissions.sales,
        cash_payment: permissions.cash,
        card_payment: permissions.card
    };
    const denied = [];
    const unreported = [];
    const unreportedPayment = [];
    const unreportedSales = [];
    const normalizePermissionStatus = value => {
        if (value === true) return 'allowed';
        if (value === false) return 'denied';
        return String(value || '').trim().toLowerCase();
    };
    for (const key of required) {
        const status = normalizePermissionStatus(statusByKey[key]);
        if (status === 'allowed') continue;
        if (status === 'denied') {
            denied.push(key);
            continue;
        }
        unreported.push(key);
        if (key === 'sales') unreportedSales.push(key);
        else unreportedPayment.push(key);
    }
    const relevantUnreported = required.length ? unreported : listedUnreported;
    const warning = relevantUnreported.length || listedUnreported.length
        ? String(permissions.warning || 'permission_unreported')
        : null;
    const blockingCode = denied.length || unreportedSales.length
        ? 'checkbox_cashier_permissions_missing'
        : unreportedPayment.length
            ? 'checkbox_payment_permission_unreported'
            : null;
    return {
        warning,
        unreported: relevantUnreported,
        denied,
        required,
        unreportedSales,
        unreportedPayment,
        blockingCode,
        onlyUnreportedPayment: Boolean(blockingCode === 'checkbox_payment_permission_unreported' && unreportedPayment.length === unreported.length)
    };
}

function paymentPermissionBlockedByPolicy(permissionDetails = {}, permissionPolicy = {}) {
    if (!permissionDetails.blockingCode) return false;
    return !(permissionDetails.onlyUnreportedPayment === true && permissionPolicy.allowed === true);
}

function nowIso(now = new Date()) {
    return now instanceof Date ? now.toISOString() : new Date(now).toISOString();
}

function millisBetween(start, end) {
    const diff = new Date(end).getTime() - new Date(start).getTime();
    return Number.isFinite(diff) ? Math.max(0, diff) : null;
}

function readinessExpiresAt(now = new Date(), ttlMs = READINESS_TTL_MS) {
    return new Date(new Date(now).getTime() + Math.max(5_000, Math.min(Number(ttlMs || READINESS_TTL_MS), 5 * 60 * 1000)));
}

function publicError(error) {
    const code = String(error?.code || error?.name || 'checkbox_readiness_error').slice(0, 80);
    const status = Number(error?.status || error?.statusCode || 503);
    const sanitized = redactCheckboxDiagnostics({
        message: String(error?.message || code),
        details: error?.details == null ? null : error.details
    });
    return {
        code,
        status,
        retryable: error?.retryable === true,
        unknown: error?.unknown === true,
        message: String(sanitized.message || code).slice(0, 500),
        details: sanitized.details
    };
}

function publicFiscalQueueStatus(row = {}) {
    const fiscalStatus = String(row.fiscal_status || row.fiscalStatus || '').trim().toLowerCase();
    const outboxStatus = String(row.outbox_status || row.outboxStatus || '').trim().toLowerCase();
    const attempts = Number(row.attempts == null ? 0 : row.attempts);
    const maxAttempts = Number(row.max_attempts == null ? row.maxAttempts == null ? 0 : row.maxAttempts : row.max_attempts);
    if (outboxStatus === 'dead') return 'dead';
    if (outboxStatus === 'failed') {
        return maxAttempts > 0 && attempts >= maxAttempts ? 'failed_terminal' : 'failed_retryable';
    }
    if (outboxStatus === 'queued' && fiscalStatus === 'failed') return 'failed_retryable';
    if (TERMINAL_FAILURE_FISCAL_STATUSES.has(fiscalStatus)) return 'failed_terminal';
    return fiscalStatus || 'unknown';
}

function normalizeUnresolvedPagination({
    page = 1,
    pageSize = 50,
    cursor = null,
    snapshotRevision = null
} = {}) {
    const normalizePositiveInteger = (value, { field, defaultValue, max = Number.MAX_SAFE_INTEGER }) => {
        if (value == null || String(value).trim() === '') return defaultValue;
        const text = String(value).trim();
        if (!/^[1-9]\d*$/.test(text)) {
            throw new PaymentReadinessError(`unresolved_${field}_invalid`, `${field} must be a positive integer`, { status: 422 });
        }
        const parsed = Number(text);
        if (!Number.isSafeInteger(parsed) || parsed > max) {
            throw new PaymentReadinessError(`unresolved_${field}_invalid`, `${field} is outside the supported range`, {
                status: 422,
                details: { max }
            });
        }
        return parsed;
    };
    const normalized = {
        page: normalizePositiveInteger(page, { field: 'page', defaultValue: 1, max: 1_000_000 }),
        pageSize: normalizePositiveInteger(pageSize, { field: 'page_size', defaultValue: 50, max: 100 })
    };
    const hasCursor = cursor != null && String(cursor).trim() !== '';
    const hasSnapshotRevision = snapshotRevision != null && String(snapshotRevision).trim() !== '';
    if (hasCursor !== hasSnapshotRevision) {
        throw new PaymentReadinessError(
            'unresolved_snapshot_context_invalid',
            'Unresolved queue cursor and snapshot revision must be provided together',
            { status: 422 }
        );
    }
    if (normalized.page === 1 && (hasCursor || hasSnapshotRevision)) {
        throw new PaymentReadinessError(
            'unresolved_snapshot_context_invalid',
            'The first unresolved queue page must start a fresh snapshot',
            { status: 422 }
        );
    }
    if (normalized.page > 1 && (!hasCursor || !hasSnapshotRevision)) {
        throw new PaymentReadinessError(
            'unresolved_snapshot_context_required',
            'Unresolved queue continuation requires a cursor and snapshot revision',
            { status: 422 }
        );
    }
    if (hasCursor) {
        normalized.cursor = normalizePositiveInteger(cursor, {
            field: 'cursor',
            defaultValue: null,
            max: Number.MAX_SAFE_INTEGER
        });
        const revision = String(snapshotRevision).trim();
        if (!/^[0-9a-f]{32}$/.test(revision)) {
            throw new PaymentReadinessError(
                'unresolved_snapshot_revision_invalid',
                'Unresolved queue snapshot revision is invalid',
                { status: 422 }
            );
        }
        normalized.snapshotRevision = revision;
    }
    return normalized;
}

function buildFiscalConfigurationSnapshot({ mapping = {}, binding = {}, runtimeConfig = {} } = {}) {
    const { registerCredentialRef, cashierCredentialRef } = assertCompleteFiscalCredentialRefs(mapping, binding);
    const snapshot = {
        provider: 'checkbox',
        provider_organization_id: mapping.provider_organization_id || null,
        provider_outlet_id: mapping.provider_outlet_id || null,
        provider_register_id: mapping.provider_register_id || null,
        provider_cashier_id: binding.provider_cashier_id || null,
        register_credential_ref: registerCredentialRef,
        cashier_credential_ref: cashierCredentialRef,
        expected_is_test: normalizeBoolean(mapping.register_expected_is_test ?? runtimeConfig.expectedIsTest),
        fiscal_profile_id: mapping.fiscal_profile_id == null ? null : Number(mapping.fiscal_profile_id),
        fiscal_location_id: mapping.fiscal_location_id == null ? null : Number(mapping.fiscal_location_id),
        fiscal_register_id: mapping.fiscal_register_id == null ? null : Number(mapping.fiscal_register_id),
        crm_profile_key: mapping.crm_profile_key || null,
        legal_entity_key: mapping.legal_entity_key || null,
        location_alias: mapping.location_alias || null,
        register_alias: mapping.register_alias || null
    };
    return { snapshot, hash: fingerprint(snapshot) };
}

function missingLocalFiscalContext(mapping = {}, binding = {}, runtimeConfig = null) {
    const missing = [];
    const credentialRefs = fiscalCredentialRefs(mapping, binding);
    if (!String(mapping.provider_organization_id || '').trim()) missing.push('provider_organization_id');
    // Checkbox's official cashier/register readiness schemas do not expose outlet_id.
    // Organization + register + cashier + is_test are the provider identity boundary.
    if (!String(mapping.provider_register_id || '').trim()) missing.push('provider_register_id');
    if (!String(binding.provider_cashier_id || '').trim()) missing.push('provider_cashier_id');
    missing.push(...credentialRefs.missing);
    if (normalizeBoolean(mapping.register_expected_is_test) == null) missing.push('expected_is_test_mapping');
    if (runtimeConfig && runtimeConfig.expectedIsTest == null) missing.push('expected_is_test_env');
    return missing;
}

function assertIntegrationOwner(mapping = {}, user = {}) {
    const ownerUserId = Number(mapping.register_metadata?.integration_owner);
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) {
        throw new PaymentReadinessError('fiscal_incident_owner_missing', 'Fiscal register integration owner is not configured as an exact user id', { status: 403 });
    }
    if (ownerUserId !== Number(user?.id)) {
        throw new PaymentReadinessError('fiscal_incident_owner_denied', 'Only the exact fiscal integration owner can manage incidents', { status: 403 });
    }
    return true;
}

function assertPhase1CloseIntegrationOwner(mapping = {}, user = {}) {
    const ownerUserId = Number(mapping.register_metadata?.integration_owner);
    if (!Number.isSafeInteger(ownerUserId) || ownerUserId <= 0) {
        throw new PaymentReadinessError('phase1_close_owner_missing', 'Fiscal register integration owner is not configured as an exact user id', { status: 403 });
    }
    if (ownerUserId !== Number(user?.id)) {
        throw new PaymentReadinessError('phase1_close_owner_denied', 'Only the exact fiscal integration owner can close the Phase-1 shift', { status: 403 });
    }
    return true;
}

async function withTransaction(dbPool, run) {
    const client = await dbPool.connect();
    try {
        await client.query('BEGIN');
        const result = await run(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function loadPilotMapping(client, {
    crmProfileKey,
    locationAlias,
    registerAlias,
    lockConfiguration = false
} = {}) {
    const scope = normalizeFiscalScope({ crmProfileKey, locationAlias, registerAlias });
    const lockClause = lockConfiguration ? ' FOR UPDATE OF fp, fl, fr' : '';
    const result = await client.query(
        `SELECT
             fp.id AS fiscal_profile_id,
             fp.crm_profile_key,
             fp.legal_entity_key,
             fp.legal_entity_name,
             fp.provider_organization_id,
             fp.status AS fiscal_profile_status,
             fl.id AS fiscal_location_id,
             fl.location_alias,
             fl.provider_outlet_id,
             fr.id AS fiscal_register_id,
             fr.register_alias,
             fr.display_name AS register_display_name,
             fr.provider,
             fr.provider_register_id,
             fr.provider_license_ref,
             fr.metadata AS register_metadata,
             COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test,
             fr.status AS fiscal_register_status,
             fr.feature_enabled,
             fr.acceptance_enabled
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
            AND fp.status = 'active'${lockClause}`,
        [scope.crmProfileKey, scope.locationAlias, scope.registerAlias]
    );
    if (result.rows.length !== 1) {
        return { mapping: null, matches: result.rows.length };
    }
    return { mapping: result.rows[0], matches: 1 };
}

async function loadMappingByIds(client, {
    fiscalProfileId,
    fiscalLocationId,
    fiscalRegisterId
} = {}) {
    const result = await client.query(
        `SELECT
             fp.id AS fiscal_profile_id,
             fp.crm_profile_key,
             fp.legal_entity_key,
             fp.legal_entity_name,
             fp.provider_organization_id,
             fp.status AS fiscal_profile_status,
             fl.id AS fiscal_location_id,
             fl.location_alias,
             fl.provider_outlet_id,
             fr.id AS fiscal_register_id,
             fr.register_alias,
             fr.display_name AS register_display_name,
             fr.provider,
             fr.provider_register_id,
             fr.provider_license_ref,
             fr.metadata AS register_metadata,
             COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test,
             fr.status AS fiscal_register_status,
             fr.feature_enabled,
             fr.acceptance_enabled
           FROM fiscal_profiles fp
           JOIN fiscal_locations fl
             ON fl.fiscal_profile_id = fp.id
            AND fl.crm_profile_key = fp.crm_profile_key
            AND fl.id = $2
            AND fl.status = 'active'
           JOIN fiscal_registers fr
             ON fr.fiscal_profile_id = fp.id
            AND fr.fiscal_location_id = fl.id
            AND fr.crm_profile_key = fp.crm_profile_key
            AND fr.id = $3
            AND fr.status = 'active'
          WHERE fp.id = $1
            AND fp.status = 'active'`,
        [fiscalProfileId, fiscalLocationId, fiscalRegisterId]
    );
    if (result.rows.length !== 1) return null;
    return result.rows[0];
}

async function loadTaxMappingReadiness(client, mapping, { businessContext = null } = {}) {
    if (!mapping) return { ready: false, activeCodes: [], mappedCodes: [], missingCodes: [] };
    const logicalBusinessContext = normalizeKnownBusinessContext(businessContext || mapping.crm_profile_key);
    if (!logicalBusinessContext) {
        throw new PaymentReadinessError('fiscal_business_context_unknown', 'Fiscal business context is unknown', { status: 409 });
    }
    const active = await client.query(
        `SELECT 'admission_ticket'::text AS item_type, code AS item_code
           FROM admission_ticket_types
          WHERE business_context = $1
            AND is_active = TRUE
          UNION ALL
         SELECT 'catalog_sale'::text AS item_type, p.id AS item_code
           FROM products p
           JOIN price_rules pr
             ON pr.product_id = p.id
            AND pr.value > 0
          WHERE p.business_context = $1
            AND p.is_active = TRUE
            AND COALESCE(p.availability_status, 'active') = 'active'
          GROUP BY p.id
         HAVING COUNT(*) = 1
          ORDER BY item_type, item_code`,
        [logicalBusinessContext]
    );
    const activeItems = active.rows.map(row => ({
        itemType: String(row.item_type || '').trim(),
        itemCode: String(row.item_code || '').trim()
    })).filter(item => item.itemType && item.itemCode);
    const activeCodes = [...new Set(activeItems.map(item => item.itemCode))];
    if (!activeItems.length) return { ready: false, activeCodes, mappedCodes: [], missingCodes: [], activeItems, mappedItems: [], missingItems: [] };
    const mapped = await client.query(
        `SELECT source_type, item_type, item_code, provider_tax_id, tax_mode
           FROM fiscal_item_mappings
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND crm_profile_key = $3
            AND COALESCE(business_context, crm_profile_key) = $4
            AND source_type IN ('admission_ticket', 'catalog_sale')
            AND item_type = source_type
            AND provider = 'checkbox'
            AND status = 'active'
            AND BTRIM(fiscal_item_name) <> ''
            AND (
                (
                    source_type = 'admission_ticket'
                    AND (
                        (
                            tax_mode = 'taxed'
                            AND BTRIM(COALESCE(provider_tax_id, '')) <> ''
                            AND provider_tax_id !~* '^admission_tariff:'
                        )
                        OR (
                            tax_mode = 'untaxed'
                            AND NULLIF(BTRIM(COALESCE(provider_tax_id, '')), '') IS NULL
                        )
                    )
                )
                OR (
                    source_type = 'catalog_sale'
                    AND
                    tax_mode = 'untaxed'
                    AND NULLIF(BTRIM(COALESCE(provider_tax_id, '')), '') IS NULL
                    AND tax_code IS NULL
                    AND tax_rate_bps IS NULL
                )
            )`,
        [mapping.fiscal_profile_id, mapping.fiscal_register_id, mapping.crm_profile_key, logicalBusinessContext]
    );
    const requiredKeys = new Set(activeItems.map(item => `${item.itemType}:${item.itemCode}`));
    const mappedItems = mapped.rows.map(row => ({
        itemType: String(row.item_type || '').trim(),
        itemCode: String(row.item_code || '').trim()
    })).filter(item => requiredKeys.has(`${item.itemType}:${item.itemCode}`));
    const mappedKeys = new Set(mappedItems.map(item => `${item.itemType}:${item.itemCode}`));
    const mappedCodes = [...new Set(mappedItems.map(item => item.itemCode))];
    const providerTaxIds = [...new Set(mapped.rows
        .filter(row => String(row.tax_mode || 'taxed').trim().toLowerCase() === 'taxed')
        .map(row => String(row.provider_tax_id || '').trim())
        .filter(Boolean))];
    const missingItems = activeItems.filter(item => !mappedKeys.has(`${item.itemType}:${item.itemCode}`));
    const missingCodes = [...new Set(missingItems.map(item => item.itemCode))];
    return {
        ready: missingItems.length === 0,
        activeCodes,
        mappedCodes,
        missingCodes,
        activeItems,
        mappedItems,
        missingItems,
        providerTaxIds
    };
}

function normalizePaymentTaxRows(rows = []) {
    if (!Array.isArray(rows) || !rows.length) {
        throw new PaymentReadinessError('payment_order_items_missing', 'Payment order has no immutable fiscal items', { status: 409 });
    }
    return rows.map(row => {
        const lineNumber = Number(row.line_number);
        const itemCode = String(row.item_code || '').trim();
        const taxMode = String(row.tax_mode || 'taxed').trim().toLowerCase();
        const providerTaxId = String(row.provider_tax_id || '').trim() || null;
        const valid = Number.isSafeInteger(lineNumber)
            && lineNumber > 0
            && Boolean(itemCode)
            && (taxMode === 'untaxed'
                ? providerTaxId == null
                : taxMode === 'taxed' && Boolean(providerTaxId) && !/^admission_tariff:/i.test(providerTaxId));
        if (!valid) {
            throw new PaymentReadinessError('payment_order_fiscal_item_not_ready', 'Immutable payment item tax mapping is incomplete', {
                status: 409,
                details: { lineNumber: Number.isSafeInteger(lineNumber) ? lineNumber : null }
            });
        }
        return {
            lineNumber,
            itemCode,
            taxMode,
            providerTaxId
        };
    }).sort((a, b) => a.lineNumber - b.lineNumber);
}

function paymentTaxContext(rows = []) {
    const items = normalizePaymentTaxRows(rows);
    return {
        items,
        providerTaxIds: [...new Set(items.map(item => item.providerTaxId).filter(Boolean))].sort(),
        fingerprint: fingerprint(items)
    };
}

async function loadPaymentOrderTaxContext(client, {
    paymentOrderId,
    fiscalProfileId,
    fiscalRegisterId,
    crmProfileKey,
    lockConfiguration = false
} = {}) {
    const immutable = await client.query(
        `SELECT line_number, item_type, item_code, provider_tax_id, COALESCE(tax_mode, 'taxed') AS tax_mode
           FROM payment_order_items
          WHERE fiscal_profile_id = $1
            AND payment_order_id = $2
          ORDER BY line_number ASC`,
        [fiscalProfileId, paymentOrderId]
    );
    const immutableContext = paymentTaxContext(immutable.rows);
    const itemTypes = [...new Set(immutable.rows.map(row => String(row.item_type || 'admission_ticket').trim()).filter(Boolean))];
    if (itemTypes.length !== 1 || !['admission_ticket', 'catalog_sale'].includes(itemTypes[0])) {
        throw new PaymentReadinessError('payment_item_type_mixed_or_invalid', 'Payment order must contain one supported item type', { status: 409 });
    }
    const itemType = itemTypes[0];
    const itemCodes = [...new Set(immutableContext.items.map(item => item.itemCode))];
    const lockClause = lockConfiguration ? ' FOR UPDATE' : '';
    const isAdmission = itemType === 'admission_ticket';
    const current = await client.query(
        `SELECT item_code, provider_tax_id, COALESCE(tax_mode, 'taxed') AS tax_mode
           FROM fiscal_item_mappings
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND crm_profile_key = $3
            AND source_type = ${isAdmission ? "'admission_ticket'" : '$5'}
            AND item_type = ${isAdmission ? "'admission_ticket'" : '$5'}
            AND provider = 'checkbox'
            AND status = 'active'
            AND item_code = ANY($4::text[])${lockClause}`,
        isAdmission
            ? [fiscalProfileId, fiscalRegisterId, crmProfileKey, itemCodes]
            : [fiscalProfileId, fiscalRegisterId, crmProfileKey, itemCodes, itemType]
    );
    const currentByCode = new Map();
    for (const row of current.rows) {
        const itemCode = String(row.item_code || '').trim();
        if (!itemCode || currentByCode.has(itemCode)) {
            throw new PaymentReadinessError('payment_fiscal_tax_mapping_changed', 'Active fiscal tax mapping is missing or ambiguous for this payment', {
                status: 409
            });
        }
        currentByCode.set(itemCode, row);
    }
    const projected = immutableContext.items.map(item => {
        const currentRow = currentByCode.get(item.itemCode);
        return {
            line_number: item.lineNumber,
            item_code: item.itemCode,
            tax_mode: currentRow?.tax_mode,
            provider_tax_id: currentRow?.provider_tax_id
        };
    });
    let currentContext;
    try {
        currentContext = paymentTaxContext(projected);
    } catch (error) {
        if (error instanceof PaymentReadinessError) {
            throw new PaymentReadinessError('payment_fiscal_tax_mapping_changed', 'Active fiscal tax mapping no longer matches this payment', {
                status: 409
            });
        }
        throw error;
    }
    if (currentContext.fingerprint !== immutableContext.fingerprint) {
        throw new PaymentReadinessError('payment_fiscal_tax_mapping_changed', 'Active fiscal tax mapping changed after payment order creation', {
            status: 409
        });
    }
    return immutableContext;
}

async function loadLatestLocalShift(client, mapping, { lockConfiguration = false } = {}) {
    if (!mapping) return null;
    const lockClause = lockConfiguration ? ' FOR UPDATE OF shift' : '';
    const result = await client.query(
        `SELECT shift.*,
                open_operation.provider_operation_id AS open_provider_operation_id
           FROM fiscal_shifts shift
           LEFT JOIN fiscal_operations open_operation
             ON open_operation.id = shift.open_operation_id
            AND open_operation.fiscal_profile_id = shift.fiscal_profile_id
            AND open_operation.fiscal_register_id = shift.fiscal_register_id
            AND open_operation.fiscal_shift_id = shift.id
            AND open_operation.operation_type = 'shift_open'
          WHERE shift.fiscal_profile_id = $1
            AND shift.fiscal_register_id = $2
            AND (
                shift.status IN ('opening', 'open', 'closing')
                OR shift.lifecycle_stage IN ('CREATED', 'OPENING', 'OPENED', 'CLOSING')
            )
           ORDER BY shift.opened_at DESC NULLS LAST, shift.id DESC
           LIMIT 2${lockClause}`,
        [mapping.fiscal_profile_id, mapping.fiscal_register_id]
    );
    if (result.rows.length > 1) {
        throw new PaymentReadinessError('local_shift_ambiguous', 'Multiple unresolved fiscal shifts exist for this register', {
            status: 409
        });
    }
    return result.rows[0] || null;
}

function localShiftState(shift) {
    if (!shift) return 'closed';
    const status = String(shift.status || '').trim().toLowerCase();
    const lifecycleStage = String(shift.lifecycle_stage || '').trim().toUpperCase();
    if (status === 'open' && lifecycleStage === 'OPENED') return 'open';
    if (status === 'opening' && ['CREATED', 'OPENING'].includes(lifecycleStage)) return 'opening';
    if (status === 'closing' && lifecycleStage === 'CLOSING') return 'closing';
    if (status === 'closed' && lifecycleStage === 'CLOSED') return 'closed';
    return 'local_stale';
}

function reconcileCachedShiftReadiness(snapshotRow, localShift) {
    const snapshotState = String(snapshotRow?.shift_state || '').trim().toLowerCase();
    const currentState = localShiftState(localShift);
    const snapshotProviderShiftId = String(snapshotRow?.provider_shift_id || '').trim();
    const currentProviderShiftId = String(localShift?.provider_shift_id || '').trim();
    let matches = false;

    if (snapshotState === 'closed') {
        matches = currentState === 'closed';
    } else if (snapshotState === 'open') {
        matches = currentState === 'open'
            && Boolean(snapshotProviderShiftId)
            && snapshotProviderShiftId === currentProviderShiftId;
    } else if (snapshotState === 'external_open') {
        matches = currentState === 'closed' && !currentProviderShiftId;
    } else if (snapshotState === 'opening') {
        matches = currentState === 'opening'
            && (!snapshotProviderShiftId || snapshotProviderShiftId === currentProviderShiftId);
    } else if (snapshotState === 'closing') {
        matches = currentState === 'closing'
            && Boolean(snapshotProviderShiftId)
            && snapshotProviderShiftId === currentProviderShiftId;
    } else if (snapshotState === 'local_stale') {
        matches = currentState === 'local_stale'
            && (!snapshotProviderShiftId || !currentProviderShiftId || snapshotProviderShiftId === currentProviderShiftId);
    }

    if (matches) {
        return { matches: true, shiftState: snapshotState, readinessCode: null };
    }

    const readinessCode = currentState === 'opening'
        ? 'shift_opening'
        : currentState === 'closing'
            ? 'shift_closing'
            : currentState === 'local_stale'
                ? 'local_shift_requires_reconciliation'
                : 'readiness_context_changed';
    return {
        matches: false,
        shiftState: currentState,
        readinessCode
    };
}

async function countClosedShiftBlockedSales(client, mapping) {
    if (!mapping) return 0;
    const result = await client.query(
        `SELECT COUNT(*)::integer AS count
           FROM fiscal_operations operation
           JOIN payment_orders payment
             ON payment.id = operation.payment_order_id
            AND payment.fiscal_profile_id = operation.fiscal_profile_id
           JOIN payment_outbox_jobs job
             ON job.fiscal_operation_id = operation.id
            AND job.fiscal_profile_id = operation.fiscal_profile_id
          WHERE operation.fiscal_profile_id = $1
            AND operation.fiscal_register_id = $2
            AND operation.operation_type = 'sale'
            AND operation.status = 'blocked'
            AND operation.last_error_code = $3
            AND payment.payment_status = 'confirmed'
            AND payment.fiscal_status <> 'fiscalized'
            AND job.job_type = 'receipt_sell'
            AND job.status = 'dead'`,
        [mapping.fiscal_profile_id, mapping.fiscal_register_id, CLOSED_SHIFT_PRE_SUBMIT_ERROR_CODE]
    );
    return Number(result.rows[0]?.count || 0);
}

async function loadSelectedReadinessBinding(client, {
    bindingId,
    cashierUserId = null,
    mapping
} = {}) {
    const id = Number(bindingId);
    if (!Number.isSafeInteger(id) || id <= 0 || !mapping) {
        throw new PaymentReadinessError('cashier_binding_id_invalid', 'Cashier binding option is invalid', { status: 422 });
    }
    const normalizedCashierUserId = cashierUserId == null ? null : Number(cashierUserId);
    if (cashierUserId != null && (!Number.isSafeInteger(normalizedCashierUserId) || normalizedCashierUserId <= 0)) {
        throw new PaymentReadinessError('cashier_binding_user_invalid', 'Cashier binding user is invalid', { status: 422 });
    }
    const result = await client.query(
        `SELECT
             binding.*,
             profile.crm_profile_key,
             register.fiscal_location_id AS register_fiscal_location_id,
             location.location_alias
           FROM fiscal_cashier_bindings binding
           JOIN fiscal_profiles profile
             ON profile.id = binding.fiscal_profile_id
           JOIN fiscal_registers register
             ON register.id = binding.fiscal_register_id
            AND register.fiscal_profile_id = binding.fiscal_profile_id
           JOIN fiscal_locations location
             ON location.id = binding.fiscal_location_id
            AND location.fiscal_profile_id = binding.fiscal_profile_id
          WHERE binding.id = $1
            AND binding.fiscal_profile_id = $2
            AND binding.fiscal_register_id = $3
            AND ($4::bigint IS NULL OR binding.user_id = $4::bigint)
            AND binding.provider = 'checkbox'
            AND binding.status = 'active'
            AND NULLIF(BTRIM(binding.provider_cashier_login_ref), '') IS NOT NULL
          LIMIT 2`,
        [id, mapping.fiscal_profile_id, mapping.fiscal_register_id, normalizedCashierUserId]
    );
    if (result.rows.length !== 1) {
        throw new PaymentReadinessError('cashier_binding_scope_invalid', 'Selected cashier is not active for this register', { status: 409 });
    }
    return result.rows[0];
}

async function loadScope(client, {
    user = null,
    cashierUserId = null,
    cashierBindingId = null,
    crmProfileKey,
    locationAlias,
    registerAlias,
    action = 'payments.view',
    authorizationCrmProfileKey = null,
    requireUserAuthorization = true,
    requireFiscalBinding = true,
    lockConfiguration = false
} = {}) {
    const { mapping, matches } = await loadPilotMapping(client, { crmProfileKey, locationAlias, registerAlias, lockConfiguration });
    if (!mapping) return { mapping: null, binding: null, matches, tax: { ready: false, missingCodes: [] }, shift: null, blockingClosedShiftSaleCount: 0, runtimeConfig: null, configHash: null };
    let binding = null;
    if (requireUserAuthorization) {
        const hasSelectedCashier = cashierBindingId != null;
        const hasLogicalAuthorizationScope = Boolean(authorizationCrmProfileKey);
        if (hasSelectedCashier || hasLogicalAuthorizationScope) {
            await authorizeFiscalActorAction(client, {
                user,
                action,
                crmProfileKey: authorizationCrmProfileKey || mapping.crm_profile_key
            });
        } else {
            await authorizeFiscalAction(client, {
                user,
                action,
                fiscalProfileId: mapping.fiscal_profile_id,
                crmProfileKey: mapping.crm_profile_key,
                fiscalLocationId: mapping.fiscal_location_id,
                fiscalRegisterId: mapping.fiscal_register_id
            });
        }
        if (hasSelectedCashier) {
            binding = await loadSelectedReadinessBinding(client, {
                bindingId: cashierBindingId,
                cashierUserId,
                mapping
            });
            assertFiscalCashierBindingCapability(binding, action);
        } else if (!hasLogicalAuthorizationScope) {
            binding = await loadFiscalCashierBinding(client, {
                userId: cashierUserId || user?.id,
                fiscalProfileId: mapping.fiscal_profile_id,
                fiscalRegisterId: mapping.fiscal_register_id
            });
        } else if (requireFiscalBinding && cashierUserId != null) {
            // Admission-ticket compatibility: legacy callers persist the fiscal
            // cashier user but do not yet persist an explicit binding id.
            // Catalog-sale routes always provide the selected binding id.
            binding = await loadFiscalCashierBinding(client, {
                userId: cashierUserId,
                fiscalProfileId: mapping.fiscal_profile_id,
                fiscalRegisterId: mapping.fiscal_register_id
            });
            assertFiscalCashierBindingCapability(binding, action);
        } else if (requireFiscalBinding) {
            binding = null;
        }
        if (lockConfiguration && binding) {
            const lockedBinding = await client.query(
                `SELECT id
                   FROM fiscal_cashier_bindings
                  WHERE id = $1
                    AND fiscal_profile_id = $2
                    AND fiscal_register_id = $3
                    AND status = 'active'
                  FOR UPDATE`,
                [binding.id, mapping.fiscal_profile_id, mapping.fiscal_register_id]
            );
            if (lockedBinding.rows.length !== 1) {
                throw new PaymentReadinessError('binding_changed_during_readiness', 'Fiscal cashier binding changed during payment readiness', {
                    status: 409
                });
            }
        }
    }
    const tax = await loadTaxMappingReadiness(client, mapping, {
        businessContext: authorizationCrmProfileKey || mapping.crm_profile_key
    });
    const shift = await loadLatestLocalShift(client, mapping, { lockConfiguration });
    const blockingClosedShiftSaleCount = await countClosedShiftBlockedSales(client, mapping);
    return { mapping, binding, matches, tax, shift, blockingClosedShiftSaleCount, runtimeConfig: null, configHash: null };
}

async function loadScopeForBinding(client, bindingRow) {
    const mapping = await loadMappingByIds(client, {
        fiscalProfileId: bindingRow.fiscal_profile_id,
        fiscalLocationId: bindingRow.fiscal_location_id,
        fiscalRegisterId: bindingRow.fiscal_register_id
    });
    if (!mapping) return null;
    const tax = await loadTaxMappingReadiness(client, mapping);
    const shift = await loadLatestLocalShift(client, mapping);
    const blockingClosedShiftSaleCount = await countClosedShiftBlockedSales(client, mapping);
    return { mapping, binding: bindingRow, matches: 1, tax, shift, blockingClosedShiftSaleCount };
}

function baseReadiness({
    checkboxIntegrationEnabled,
    paymentAcceptanceEnabled = true,
    mapping,
    matches = 0,
    binding,
    tax,
    shift,
    blockingClosedShiftSaleCount = 0,
    runtimeConfig = null,
    runtimeConfigError = null,
    now = new Date()
} = {}) {
    const missingContext = mapping && binding ? missingLocalFiscalContext(mapping, binding, runtimeConfig) : [];
    const localMappingReady = Boolean(mapping && matches === 1 && binding && missingContext.length === 0);
    const registerActive = Boolean(mapping && mapping.fiscal_register_status === 'active' && mapping.feature_enabled === true);
    const runtimeSecretsResolvable = Boolean(runtimeConfig);
    const taxMappingReady = Boolean(tax?.ready);
    const shiftState = localShiftState(shift);
    let readinessCode = 'ready';
    if (!checkboxIntegrationEnabled) readinessCode = 'global_integration_disabled';
    else if (!mapping || matches !== 1) readinessCode = matches > 1 ? 'mapping_ambiguous' : 'mapping_missing';
    else if (!binding) readinessCode = 'binding_missing';
    else if (missingContext.length) readinessCode = 'fiscal_context_incomplete';
    else if (!registerActive) readinessCode = 'register_disabled';
    else if (!taxMappingReady) readinessCode = 'tax_mapping_missing';
    else if (!runtimeSecretsResolvable) readinessCode = runtimeConfigError?.code || 'credentials_missing';
    else if (Number(blockingClosedShiftSaleCount) > 0) readinessCode = 'paid_sale_closed_shift_reconciliation_required';
    else if (shiftState === 'opening') readinessCode = 'shift_opening';
    else if (shiftState === 'closing') readinessCode = 'shift_closing';
    else if (shiftState === 'local_stale') readinessCode = 'local_shift_requires_reconciliation';
    else if (!paymentAcceptanceEnabled) readinessCode = 'payment_acceptance_disabled';
    return {
        checkboxIntegrationEnabled: Boolean(checkboxIntegrationEnabled),
        paymentAcceptanceEnabled: Boolean(paymentAcceptanceEnabled),
        localMappingReady,
        runtimeSecretsResolvable,
        providerIdentityVerified: false,
        registerActive,
        cashierReady: false,
        signatureCertificateReady: false,
        taxMappingReady,
        providerUnavailable: false,
        blockingFiscalIncident: Number(blockingClosedShiftSaleCount) > 0,
        staleReadiness: true,
        shiftState,
        readinessCode,
        providerReady: false,
        integrationReady: false,
        checkedAt: nowIso(now),
        expiresAt: readinessExpiresAt(now).toISOString(),
        missingTaxItemCodes: tax?.missingCodes || [],
        missingFiscalContext: missingContext
    };
}

const CONNECTION_RECHECK_CODES = new Set([
    'checkbox_shift_status_unknown',
    'readiness_context_changed',
    'readiness_missing',
    'readiness_stale',
    'shift_opening',
    'shift_closing',
    'local_shift_requires_reconciliation'
]);

// Read-only answer to "is this register connected and what is still missing?".
// Works with every gate off, and carries codes only: no variable names, no values.
function describeCheckboxConnection({ env = process.env, mapping = null, matches = 0, binding = null, tax = null, readiness = {} } = {}) {
    if (!mapping || matches !== 1) {
        return { status: 'not_connected', acceptsPayments: false, missing: [{ code: 'register_mapping' }] };
    }
    const missing = [];
    const refs = fiscalCredentialRefs(mapping, binding || {});
    const context = missingLocalFiscalContext(mapping, binding || {})
        .filter(code => binding || !['provider_cashier_id', 'cashier_credential_ref'].includes(code));
    missing.push(...context.map(code => ({ code: code.replace(/^provider_(\w+)_id$/, '$1_link') })));
    // Without a chosen cashier the login variables are unknown, so only complete refs are checked.
    if (binding && !refs.missing.length) {
        missing.push(...describeCheckboxRuntimeEnvGaps({
            env,
            credentialRef: refs.cashierCredentialRef,
            licenseRef: refs.registerCredentialRef,
            expectedIsTest: mapping.register_expected_is_test
        }).map(code => ({ code })));
    }
    if (tax?.ready !== true) missing.push({ code: 'tax_mapping' });
    if (mapping.feature_enabled !== true) missing.push({ code: 'register_disabled' });
    if (!isCheckboxIntegrationEnabled(env)) missing.push({ code: 'integration_disabled' });

    let status = missing.length ? 'not_connected' : 'connected';
    if (!binding) {
        missing.push({ code: 'cashier_not_selected' });
        if (status === 'connected') status = 'needs_check';
    } else if (status === 'connected' && readiness.readinessCode === 'paid_sale_closed_shift_reconciliation_required') {
        status = 'needs_check';
        missing.push({ code: 'paid_sale_needs_review' });
    } else if (status === 'connected' && readiness.providerReady !== true) {
        const recheck = readiness.providerUnavailable === true || CONNECTION_RECHECK_CODES.has(readiness.readinessCode);
        status = recheck ? 'needs_check' : 'not_connected';
        missing.push({ code: recheck ? 'checkbox_not_checked' : 'checkbox_check_failed' });
    }
    const acceptsPayments = status === 'connected' && readiness.integrationReady === true;
    if (!isCheckboxPaymentAcceptanceEnabled(env)) {
        missing.push({ code: 'acceptance_disabled' });
    } else if (mapping.acceptance_enabled !== true) missing.push({ code: 'register_acceptance_disabled' });
    return { status, acceptsPayments, missing };
}

function assertRuntimeConfigMatchesMapping(mapping = {}, runtimeConfig = {}) {
    const mappingExpected = normalizeBoolean(mapping.register_expected_is_test);
    if (mappingExpected != null && mappingExpected !== runtimeConfig.expectedIsTest) {
        throw new PaymentReadinessError('checkbox_expected_is_test_mismatch', 'Checkbox expected is_test does not match register mapping metadata', {
            status: 503,
            details: { expectedFromMapping: mappingExpected, expectedFromRuntime: runtimeConfig.expectedIsTest }
        });
    }
    if (runtimeConfig.expectedIsTest == null) {
        throw new PaymentReadinessError('checkbox_expected_is_test_required', 'Checkbox expected is_test must be explicitly configured', { status: 503 });
    }
}

function deriveIntegrationReady(state = {}) {
    return Boolean(
        state.checkboxIntegrationEnabled
        && state.localMappingReady
        && state.runtimeSecretsResolvable
        && state.providerIdentityVerified
        && state.registerActive
        && state.cashierReady
        && state.signatureCertificateReady
        && state.taxMappingReady
        && !state.providerUnavailable
        && !state.blockingFiscalIncident
        && !state.staleReadiness
        && ['closed', 'open'].includes(state.shiftState)
    );
}

function canProbeProviderReadiness(state = {}) {
    return [
        'ready',
        'payment_acceptance_disabled',
        'shift_opening',
        'shift_closing',
        'local_shift_requires_reconciliation',
        'paid_sale_closed_shift_reconciliation_required'
    ].includes(String(state.readinessCode || ''));
}

function applyPaymentAcceptanceGate(state = {}, { providerReady = deriveIntegrationReady(state) } = {}) {
    const paymentAcceptanceEnabled = state.paymentAcceptanceEnabled === true;
    const normalizedProviderReady = providerReady === true;
    return {
        ...state,
        paymentAcceptanceEnabled,
        providerReady: normalizedProviderReady,
        readinessCode: normalizedProviderReady && !paymentAcceptanceEnabled
            ? 'payment_acceptance_disabled'
            : state.readinessCode,
        integrationReady: normalizedProviderReady && paymentAcceptanceEnabled
    };
}

function finalizeFreshReadiness(state = {}) {
    return applyPaymentAcceptanceGate(state, {
        providerReady: deriveIntegrationReady(state)
    });
}

function sanitizePersistedReadinessDetails(result = {}) {
    const source = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
    const permissionDetails = paymentPermissionSnapshotDetails(source);
    const requiredTender = ['cash', 'card_terminal_manual'].includes(source.requiredTender)
        ? source.requiredTender
        : null;
    return {
        ...(source.error ? {
            error: {
                code: String(source.error.code || 'checkbox_readiness_error').slice(0, 80),
                status: Number(source.error.status || 503),
                retryable: source.error.retryable === true,
                unknown: source.error.unknown === true
            }
        } : {}),
        ...(source.cashier ? {
            cashier: {
                identityVerified: source.cashier.identityVerified === true,
                organizationVerified: source.cashier.organizationVerified === true,
                blocked: source.cashier.blocked === true,
                isTest: typeof source.cashier.isTest === 'boolean' ? source.cashier.isTest : null,
                certificateReady: source.cashier.certificateReady === true,
                testSignature: source.cashier.testSignature === true
            }
        } : {}),
        ...(source.register ? {
            register: {
                identityVerified: source.register.identityVerified === true,
                organizationVerified: source.register.organizationVerified === true,
                isTest: typeof source.register.isTest === 'boolean' ? source.register.isTest : null,
                online: source.register.online === true,
                documentsStateAvailable: source.register.documentsStateAvailable === true
            }
        } : {}),
        ...(source.permissions ? {
            permissions: {
                sales: ['allowed', 'denied', 'unreported'].includes(source.permissions.sales) ? source.permissions.sales : null,
                cash: ['allowed', 'denied', 'unreported'].includes(source.permissions.cash) ? source.permissions.cash : null,
                card: ['allowed', 'denied', 'unreported'].includes(source.permissions.card) ? source.permissions.card : null,
                warning: permissionDetails.warning,
                unreported: permissionDetails.unreported
            }
        } : {}),
        requiredTender,
        unreportedPaymentPermissionOverrideRequested: source.unreportedPaymentPermissionOverrideRequested === true,
        unreportedPaymentPermissionOverrideApplied: source.unreportedPaymentPermissionOverrideApplied === true,
        ...(source.signature ? {
            signature: {
                online: source.signature.online === true,
                type: String(source.signature.type || '').trim().toUpperCase() || null,
                shiftOpenPossible: source.signature.shiftOpenPossible === true
            }
        } : {}),
        ...(source.taxes ? {
            taxes: {
                expectedCount: Number(source.taxes.expectedCount || 0),
                availableCount: Number(source.taxes.availableCount || 0),
                exactPaymentTaxSnapshot: source.taxes.exactPaymentTaxSnapshot === true
            }
        } : {}),
        ...(source.shift ? {
            shift: {
                state: String(source.shift.state || 'unknown').slice(0, 40),
                status: source.shift.status == null ? null : String(source.shift.status).slice(0, 40),
                localShiftMatched: source.shift.localShiftMatched === true,
                providerShiftPresent: source.shift.providerShiftPresent === true
            }
        } : {})
    };
}

function serializeReadinessSnapshot(row = {}) {
    if (!row) return null;
    const result = sanitizePersistedReadinessDetails(row.result_snapshot || {});
    const permissionDetails = paymentPermissionSnapshotDetails(result);
    return {
        id: Number(row.id),
        readinessCode: row.readiness_code,
        integrationReady: Boolean(row.integration_ready),
        localMappingReady: Boolean(row.local_mapping_ready),
        runtimeSecretsResolvable: Boolean(row.runtime_secrets_resolvable),
        providerIdentityVerified: Boolean(row.provider_identity_verified),
        registerActive: Boolean(row.register_active),
        cashierReady: Boolean(row.cashier_ready),
        signatureCertificateReady: Boolean(row.signature_certificate_ready),
        taxMappingReady: Boolean(row.tax_mapping_ready),
        providerUnavailable: Boolean(row.provider_unavailable),
        staleReadiness: Boolean(row.stale_readiness) || new Date(row.expires_at).getTime() <= Date.now(),
        shiftState: row.shift_state,
        checkedAt: row.checked_at || null,
        expiresAt: row.expires_at || null,
        latencyMs: row.latency_ms == null ? null : Number(row.latency_ms),
        providerShiftPresent: Boolean(row.provider_shift_id),
        expectedIsTest: typeof row.expected_is_test === 'boolean' ? row.expected_is_test : null,
        paymentPermissionWarning: permissionDetails.warning,
        unreportedPaymentPermissions: permissionDetails.unreported,
        result
    };
}

async function loadLatestReadinessSnapshot(client, scope) {
    if (!scope?.mapping) return null;
    const hash = String(scope.configHash || '').trim();
    const credentialRefs = fiscalCredentialRefs(scope.mapping, scope.binding);
    const result = await client.query(
        `SELECT *
           FROM checkbox_readiness_snapshots
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND COALESCE(register_credential_ref, '') = COALESCE($3::text, '')
            AND COALESCE(cashier_credential_ref, '') = COALESCE($4::text, '')
            AND ($5::text IS NULL OR fiscal_configuration_hash = $5)
          ORDER BY checked_at DESC, id DESC
          LIMIT 1`,
        [
            scope.mapping.fiscal_profile_id,
            scope.mapping.fiscal_register_id,
            credentialRefs.registerCredentialRef,
            credentialRefs.cashierCredentialRef,
            hash || null
        ]
    );
    return result.rows[0] || null;
}

async function insertReadinessSnapshot(client, scope, state, details = {}) {
    const mapping = scope.mapping;
    if (!mapping) return null;
    const credentialRefs = fiscalCredentialRefs(mapping, scope.binding);
    const expiresAt = state.expiresAt || readinessExpiresAt().toISOString();
    const row = await client.query(
        `INSERT INTO checkbox_readiness_snapshots (
             fiscal_profile_id, fiscal_register_id, fiscal_location_id, crm_profile_key,
             register_credential_ref, cashier_credential_ref, fiscal_configuration_hash,
             readiness_code, integration_ready, local_mapping_ready, runtime_secrets_resolvable,
             provider_identity_verified, register_active, cashier_ready, signature_certificate_ready,
             tax_mapping_ready, provider_unavailable, stale_readiness, shift_state,
             provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
             provider_shift_id, expected_is_test, checked_at, expires_at, latency_ms, result_snapshot
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                 $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, NOW(), $26::timestamptz, $27, $28::jsonb)
         RETURNING *`,
        [
            mapping.fiscal_profile_id,
            mapping.fiscal_register_id,
            mapping.fiscal_location_id,
            mapping.crm_profile_key,
            credentialRefs.registerCredentialRef,
            credentialRefs.cashierCredentialRef,
            scope.configHash || null,
            state.readinessCode,
            state.integrationReady === true,
            state.localMappingReady === true,
            state.runtimeSecretsResolvable === true,
            state.providerIdentityVerified === true,
            state.registerActive === true,
            state.cashierReady === true,
            state.signatureCertificateReady === true,
            state.taxMappingReady === true,
            state.providerUnavailable === true,
            state.staleReadiness === true,
            state.shiftState || 'unknown',
            mapping.provider_organization_id || null,
            mapping.provider_outlet_id || null,
            mapping.provider_register_id || null,
            scope.binding?.provider_cashier_id || null,
            state.providerShiftId || null,
            normalizeBoolean(scope.runtimeConfig?.expectedIsTest),
            expiresAt,
            state.latencyMs == null ? null : Number(state.latencyMs),
            JSON.stringify(sanitizePersistedReadinessDetails(details))
        ]
    );
    return row.rows[0];
}

async function prepareReadinessScope({
    dbPool = pool,
    user = null,
    cashierUserId = null,
    cashierBindingId = null,
    crmProfileKey,
    locationAlias,
    registerAlias,
    action = 'payments.view',
    authorizationCrmProfileKey = null,
    requireUserAuthorization = true,
    paymentOrderId = null,
    lockConfiguration = false,
    env = process.env,
    now = new Date()
} = {}) {
    return withTransaction(dbPool, async client => {
        const checkboxIntegrationEnabled = isCheckboxIntegrationEnabled(env);
        const scope = await loadScope(client, {
            user,
            cashierUserId,
            cashierBindingId,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action,
            authorizationCrmProfileKey,
            requireUserAuthorization,
            lockConfiguration
        });
        const paymentAcceptanceEnabled = isCheckboxPaymentAcceptanceEnabled(env)
            && scope.mapping?.acceptance_enabled === true;
        let runtimeConfig = null;
        let runtimeConfigError = null;
        if (scope.mapping && checkboxIntegrationEnabled && scope.mapping.feature_enabled === true && scope.binding) {
            try {
                const credentialRefs = assertCompleteFiscalCredentialRefs(scope.mapping, scope.binding);
                runtimeConfig = loadCheckboxRuntimeConfig({
                    env,
                    credentialRef: credentialRefs.cashierCredentialRef,
                    licenseRef: credentialRefs.registerCredentialRef,
                    expectedIsTest: scope.mapping.register_expected_is_test
                });
                assertRuntimeConfigMatchesMapping(scope.mapping, runtimeConfig);
            } catch (error) {
                runtimeConfigError = publicError(error);
            }
        }
        scope.runtimeConfig = runtimeConfig;
        scope.configHash = runtimeConfig ? buildFiscalConfigurationSnapshot({ mapping: scope.mapping, binding: scope.binding, runtimeConfig }).hash : null;
        scope.paymentTaxContext = scope.mapping && paymentOrderId
            ? await loadPaymentOrderTaxContext(client, {
                paymentOrderId,
                fiscalProfileId: scope.mapping.fiscal_profile_id,
                fiscalRegisterId: scope.mapping.fiscal_register_id,
                crmProfileKey: scope.mapping.crm_profile_key,
                lockConfiguration
            })
            : null;
        if (scope.paymentTaxContext) {
            scope.tax = {
                ready: true,
                activeCodes: scope.paymentTaxContext.items.map(item => item.itemCode),
                mappedCodes: scope.paymentTaxContext.items.map(item => item.itemCode),
                missingCodes: [],
                providerTaxIds: scope.paymentTaxContext.providerTaxIds
            };
        }
        const local = baseReadiness({
            checkboxIntegrationEnabled,
            paymentAcceptanceEnabled,
            mapping: scope.mapping,
            matches: scope.matches,
            binding: scope.binding,
            tax: scope.tax,
            shift: scope.shift,
            blockingClosedShiftSaleCount: scope.blockingClosedShiftSaleCount,
            runtimeConfig,
            runtimeConfigError,
            now
        });
        return { scope, local };
    });
}

async function syncPortalClosedShift(client, scope, providerShiftStatus, providerShiftId = null) {
    const shift = scope.shift;
    if (!shift) return null;
    if (classifyShiftStatus(providerShiftStatus) !== 'closed') return null;
    const observedProviderShiftId = String(providerShiftId || '').trim();
    if (!observedProviderShiftId) return null;
    const locked = await client.query(
        `SELECT shift.*,
                open_operation.provider_operation_id AS open_provider_operation_id
           FROM fiscal_shifts shift
           LEFT JOIN fiscal_operations open_operation
             ON open_operation.id = shift.open_operation_id
            AND open_operation.fiscal_profile_id = shift.fiscal_profile_id
            AND open_operation.fiscal_register_id = shift.fiscal_register_id
            AND open_operation.fiscal_shift_id = shift.id
            AND open_operation.operation_type = 'shift_open'
          WHERE shift.id = $1
            AND shift.fiscal_profile_id = $2
            AND shift.fiscal_register_id = $3
          FOR UPDATE OF shift`,
        [shift.id, shift.fiscal_profile_id, shift.fiscal_register_id]
    );
    const currentShift = locked.rows[0] || null;
    if (!currentShift) return null;
    const lifecycleStage = String(currentShift.lifecycle_stage || '').trim().toUpperCase();
    const recoverableStatus = ['open', 'opening', 'closing', 'failed', 'blocked', 'unknown'].includes(String(currentShift.status || ''));
    if (!recoverableStatus || !['CREATED', 'OPENING', 'OPENED', 'CLOSING'].includes(lifecycleStage)) return null;
    let expectedProviderShiftId = String(currentShift.provider_shift_id || '').trim();
    let recoveredFromOpenOperation = false;
    if (
        !expectedProviderShiftId
        && ['CREATED', 'OPENING'].includes(lifecycleStage)
        && String(currentShift.open_provider_operation_id || '').trim() === observedProviderShiftId
    ) {
        expectedProviderShiftId = observedProviderShiftId;
        recoveredFromOpenOperation = true;
    }
    if (!expectedProviderShiftId || expectedProviderShiftId !== observedProviderShiftId) return null;
    const result = await client.query(
        `UPDATE fiscal_shifts
            SET status = 'closed',
                lifecycle_stage = 'CLOSED',
                provider_shift_id = COALESCE(provider_shift_id, $4),
                closed_at = COALESCE(closed_at, NOW()),
                provider_snapshot = provider_snapshot || $3::jsonb,
                updated_at = NOW()
          WHERE id = $1
            AND fiscal_profile_id = $2
            AND fiscal_register_id = $5
            AND (provider_shift_id IS NULL OR provider_shift_id = $4)
            AND lifecycle_stage IN ('CREATED', 'OPENING', 'OPENED', 'CLOSING')
          RETURNING *`,
        [
            currentShift.id,
            currentShift.fiscal_profile_id,
            JSON.stringify({
                synced_from_provider_readiness: true,
                provider_shift_status: String(providerShiftStatus || '').trim().toUpperCase(),
                provider_shift_id: observedProviderShiftId,
                recovered_from_open_operation: recoveredFromOpenOperation
            }),
            observedProviderShiftId,
            currentShift.fiscal_register_id
        ]
    );
    const syncedShift = result.rows[0] || null;
    if (!syncedShift) return null;
    const closedSaleGuard = await guardPaidPreSubmitSalesForClosedShift(client, {
        fiscalProfileId: currentShift.fiscal_profile_id,
        fiscalRegisterId: currentShift.fiscal_register_id,
        fiscalShiftId: currentShift.id,
        providerShiftId: observedProviderShiftId,
        source: 'checkbox_readiness_portal_close_sync'
    });
    const auditIdempotencyKey = `fiscal_shift_portal_close_synced:${currentShift.id}:${fingerprint({ providerShiftId: observedProviderShiftId }).slice(0, 32)}`;
    const recoveryJobs = await client.query(
        `UPDATE payment_outbox_jobs job
            SET status = CASE WHEN job.status = 'dead' THEN 'queued' ELSE job.status END,
                max_attempts = CASE WHEN job.status = 'dead' THEN job.max_attempts + 1 ELSE job.max_attempts END,
                locked_at = NULL,
                locked_by = NULL,
                lock_token = NULL,
                heartbeat_at = NULL,
                external_stage = CASE
                    WHEN operation.operation_type = 'shift_open' THEN 'shift_lookup'
                    ELSE 'shift_close_lookup'
                END,
                payload = job.payload || jsonb_build_object(
                    'external_stage', CASE
                        WHEN operation.operation_type = 'shift_open' THEN 'shift_lookup'
                        ELSE 'shift_close_lookup'
                    END,
                    'provider_shift_id', $3::text,
                    'portal_closed_sync', TRUE
                ) || CASE
                    WHEN job.status = 'dead' THEN jsonb_build_object('portal_closed_dead_recovery_used', TRUE)
                    ELSE '{}'::jsonb
                END,
                next_run_at = NOW(),
                last_error_code = NULL,
                last_error_message = NULL,
                updated_at = NOW()
           FROM fiscal_operations operation
          WHERE operation.id = job.fiscal_operation_id
            AND operation.fiscal_profile_id = job.fiscal_profile_id
            AND operation.fiscal_profile_id = $1
            AND operation.fiscal_shift_id = $2
            AND operation.operation_type IN ('shift_open', 'shift_close')
            AND job.job_type = operation.operation_type
            AND (
                job.status IN ('queued', 'failed')
                OR (
                    job.status = 'dead'
                    AND COALESCE(LOWER(job.payload->>'portal_closed_dead_recovery_used') IN ('true', '1'), FALSE) = FALSE
                )
            )
          RETURNING job.id, job.fiscal_operation_id, job.status, job.external_stage`,
        [currentShift.fiscal_profile_id, currentShift.id, observedProviderShiftId]
    );
    const activeRecoveryJobs = await client.query(
        `UPDATE payment_outbox_jobs job
            SET payload = job.payload || jsonb_build_object(
                    'portal_closed_sync_observed', TRUE,
                    'provider_shift_id', $3::text
                ),
                updated_at = NOW()
           FROM fiscal_operations operation
          WHERE operation.id = job.fiscal_operation_id
            AND operation.fiscal_profile_id = job.fiscal_profile_id
            AND operation.fiscal_profile_id = $1
            AND operation.fiscal_shift_id = $2
            AND operation.operation_type IN ('shift_open', 'shift_close')
            AND job.job_type = operation.operation_type
            AND job.status IN ('claimed', 'running')
          RETURNING job.id, job.fiscal_operation_id`,
        [currentShift.fiscal_profile_id, currentShift.id, observedProviderShiftId]
    );
    const operationIds = recoveryJobs.rows.map(row => Number(row.fiscal_operation_id)).filter(Number.isSafeInteger);
    if (operationIds.length) {
        await client.query(
            `UPDATE fiscal_operations
                SET status = CASE WHEN status = 'fiscalized' THEN status ELSE 'pending' END,
                    external_stage = CASE
                        WHEN operation_type = 'shift_open' THEN 'shift_lookup'
                        ELSE 'shift_close_lookup'
                    END,
                    last_error_code = NULL,
                    last_error_message = NULL
              WHERE fiscal_profile_id = $1
                AND fiscal_shift_id = $2
                AND id = ANY($3::bigint[])
                AND operation_type IN ('shift_open', 'shift_close')`,
            [currentShift.fiscal_profile_id, currentShift.id, operationIds]
        );
    }
    await client.query(
        `INSERT INTO fiscal_audit_events (
             fiscal_profile_id, actor_user_id, event_type, entity_table, entity_id,
             idempotency_key, before_snapshot, after_snapshot, metadata
         )
         SELECT $1::bigint, NULL::integer, 'fiscal_shift_portal_close_synced', 'fiscal_shifts', $2::bigint,
                $3::text, $4::jsonb, $5::jsonb, $6::jsonb
          WHERE NOT EXISTS (
                SELECT 1
                  FROM fiscal_audit_events
                 WHERE fiscal_profile_id = $1::bigint
                   AND event_type = 'fiscal_shift_portal_close_synced'
                   AND entity_table = 'fiscal_shifts'
                   AND entity_id = $2::bigint
                   AND idempotency_key = $3::text
          )`,
        [
            currentShift.fiscal_profile_id,
            currentShift.id,
            auditIdempotencyKey,
            JSON.stringify({
                status: currentShift.status,
                lifecycle_stage: currentShift.lifecycle_stage,
                provider_shift_id: currentShift.provider_shift_id || null
            }),
            JSON.stringify({
                status: 'closed',
                lifecycle_stage: 'CLOSED',
                provider_shift_id: observedProviderShiftId
            }),
            JSON.stringify({
                source: 'checkbox_readiness',
                lookup_only_recovery: true,
                recovered_from_open_operation: recoveredFromOpenOperation,
                recovery_job_count: recoveryJobs.rows.length,
                active_recovery_job_count: activeRecoveryJobs.rows.length,
                blocked_pre_submit_sale_count: closedSaleGuard.blocked,
                active_pre_submit_sale_count: closedSaleGuard.activeObserved
            })
        ]
    );
    return {
        shift: syncedShift,
        recoveryQueued: recoveryJobs.rows.length > 0,
        blockedPreSubmitSales: closedSaleGuard.blocked,
        activePreSubmitSales: closedSaleGuard.activeObserved
    };
}

function resolveProviderShiftReadiness({ providerShift = null, localShift = null } = {}) {
    if (!providerShift) {
        const localState = localShiftState(localShift);
        if (localState !== 'closed') {
            return {
                shiftState: 'local_stale',
                readinessCode: 'local_shift_requires_reconciliation',
                providerShiftId: null,
                localShiftMatched: false
            };
        }
        return { shiftState: 'closed', readinessCode: 'ready', providerShiftId: null, localShiftMatched: true };
    }
    const providerStatus = String(providerShift.status || '').trim().toUpperCase();
    const providerShiftId = String(providerShift.id || '').trim() || null;
    const providerLifecycle = classifyShiftStatus(providerStatus);
    if (providerLifecycle === 'opened') {
        const localProviderShiftId = String(localShift?.provider_shift_id || '').trim() || null;
        const localShiftMatched = Boolean(
            localShiftState(localShift) === 'open'
            && providerShiftId
            && localProviderShiftId
            && providerShiftId === localProviderShiftId
        );
        return {
            shiftState: localShiftMatched ? 'open' : 'external_open',
            readinessCode: localShiftMatched ? 'ready' : 'external_shift_requires_sync',
            providerShiftId,
            localShiftMatched
        };
    }
    if (providerLifecycle === 'opening') {
        return { shiftState: 'opening', readinessCode: 'shift_opening', providerShiftId, localShiftMatched: false };
    }
    if (providerLifecycle === 'closing') {
        return { shiftState: 'closing', readinessCode: 'shift_closing', providerShiftId, localShiftMatched: false };
    }
    if (providerLifecycle === 'closed') {
        const localState = localShiftState(localShift);
        const localProviderShiftId = String(localShift?.provider_shift_id || '').trim() || null;
        const localActive = ['open', 'opening', 'closing'].includes(localState);
        const localShiftMatched = Boolean(providerShiftId && localProviderShiftId && providerShiftId === localProviderShiftId);
        if (localState === 'local_stale' || (localActive && !localShiftMatched)) {
            return {
                shiftState: 'local_stale',
                readinessCode: 'local_shift_requires_reconciliation',
                providerShiftId,
                localShiftMatched: false
            };
        }
        return { shiftState: 'closed', readinessCode: 'ready', providerShiftId, localShiftMatched: !localActive || localShiftMatched };
    }
    return {
        shiftState: 'unknown',
        readinessCode: 'checkbox_shift_status_unknown',
        providerShiftId,
        localShiftMatched: false
    };
}

function freshShiftContextMatches(localShift, freshProviderReadiness = {}) {
    const freshShiftState = String(freshProviderReadiness.shiftState || '').trim();
    if (freshShiftState === 'open') {
        const providerShiftId = String(freshProviderReadiness.providerShiftId || '').trim();
        return Boolean(
            providerShiftId
            && localShiftState(localShift) === 'open'
            && String(localShift?.provider_shift_id || '').trim() === providerShiftId
        );
    }
    if (freshShiftState === 'closed') {
        return localShiftState(localShift) === 'closed';
    }
    return false;
}

function sanitizedProviderReadinessDetails({
    providerReadiness = {},
    permissionDetails = {},
    normalizedTender = null,
    unreportedPermissionPolicy = {},
    shiftResolution = {},
    paymentTaxContext = null
} = {}) {
    const permissions = providerReadiness.permissions || {};
    return {
        cashier: {
            identityVerified: true,
            organizationVerified: true,
            blocked: providerReadiness.cashier?.blocked === true,
            isTest: providerReadiness.cashier?.isTest ?? null,
            certificateReady: providerReadiness.certificate?.ready === true,
            testSignature: providerReadiness.certificate?.testSignature === true
        },
        register: {
            identityVerified: true,
            organizationVerified: true,
            isTest: providerReadiness.register?.isTest ?? null,
            online: providerReadiness.register?.offlineMode !== true && providerReadiness.register?.stayOffline !== true,
            documentsStateAvailable: Boolean(providerReadiness.register?.documentsState)
        },
        permissions: {
            sales: permissions.sales === true ? 'allowed' : permissions.sales === false ? 'denied' : 'unreported',
            cash: permissions.cashPayment === true ? 'allowed' : permissions.cashPayment === false ? 'denied' : 'unreported',
            card: permissions.cardPayment === true ? 'allowed' : permissions.cardPayment === false ? 'denied' : 'unreported',
            warning: permissionDetails.warning || null,
            unreported: permissionDetails.unreported || []
        },
        requiredTender: normalizedTender,
        unreportedPaymentPermissionOverrideRequested: unreportedPermissionPolicy.requested === true,
        unreportedPaymentPermissionOverrideApplied: unreportedPermissionPolicy.allowed === true,
        signature: {
            online: providerReadiness.signature?.online === true,
            type: String(providerReadiness.signature?.type || '').trim().toUpperCase() || null,
            shiftOpenPossible: providerReadiness.signature?.shiftOpenPossibility === true
        },
        taxes: {
            expectedCount: paymentTaxContext
                ? paymentTaxContext.providerTaxIds.length
                : Array.isArray(providerReadiness.taxes?.expected) ? providerReadiness.taxes.expected.length : 0,
            availableCount: Number(providerReadiness.taxes?.availableCount || 0),
            exactPaymentTaxSnapshot: Boolean(paymentTaxContext)
        },
        shift: {
            state: shiftResolution.shiftState || 'unknown',
            status: shiftResolution.providerStatus || null,
            localShiftMatched: shiftResolution.localShiftMatched === true,
            providerShiftPresent: Boolean(shiftResolution.providerShiftId)
        }
    };
}

async function probeProvider(scope, {
    fetchImpl,
    now = new Date(),
    timeoutMs = PROBE_TIMEOUT_MS,
    env = process.env,
    requiredTender = null
} = {}) {
    const normalizedTender = normalizeReadinessTender(requiredTender);
    const expected = {
        expectedCashierId: scope.binding?.provider_cashier_id || null,
        expectedOrganizationId: scope.mapping?.provider_organization_id || null,
        expectedRegisterId: scope.mapping?.provider_register_id || null,
        expectedIsTest: scope.runtimeConfig?.expectedIsTest
    };
    const unreportedPermissionPolicy = resolveUnreportedPaymentPermissionPolicy({
        env,
        expectedIsTest: expected.expectedIsTest
    });
    const provider = createProviderFromConfig(
        { ...scope.runtimeConfig, timeoutMs: Math.max(1000, Math.min(Number(timeoutMs || PROBE_TIMEOUT_MS), 30_000)) },
        { fetchImpl }
    );
    const startedAt = new Date(now).getTime();
    const providerReadiness = await provider.verifyReadiness(expected, {
        expectedTaxIds: scope.paymentTaxContext?.providerTaxIds || scope.tax?.providerTaxIds || [],
        requiredTender: normalizedTender,
        allowUnreportedPaymentPermissions: unreportedPermissionPolicy.allowed
    });
    let shiftResolution = resolveProviderShiftReadiness({ providerShift: null, localShift: scope.shift });
    const currentShiftObservation = await getCurrentShiftWithAbsenceProof(
        provider.client,
        expected,
        providerReadiness.register
    );
    const current = currentShiftObservation.absent
        ? null
        : normalizeShiftResponse(currentShiftObservation.payload, expected, { requireCashier: false });
    if (current?.status === OPEN_SHIFT_STATUS) {
        // The sparse current-shift response cannot prove cashier ownership. A missing
        // detailed shift is therefore an identity failure, never evidence that no shift exists.
        const shift = normalizeShiftResponse(
            await provider.client.getShiftById({ shiftId: current.id }),
            expected,
            { requireOpened: true, requireCashier: true }
        );
        shiftResolution = {
            ...resolveProviderShiftReadiness({ providerShift: shift, localShift: scope.shift }),
            providerStatus: shift.status
        };
    } else if (current) {
        shiftResolution = {
            ...resolveProviderShiftReadiness({ providerShift: current, localShift: scope.shift }),
            providerStatus: current.status
        };
    } else {
        const localLifecycle = String(scope.shift?.lifecycle_stage || '').trim().toUpperCase();
        const localShiftId = String(
            scope.shift?.provider_shift_id
            || (['CREATED', 'OPENING'].includes(localLifecycle) ? scope.shift?.open_provider_operation_id : null)
            || ''
        ).trim();
        if (localShiftId && ['CREATED', 'OPENING', 'OPENED', 'CLOSING'].includes(localLifecycle)) {
            try {
                const historical = normalizeShiftResponse(
                    await provider.client.getShiftById({ shiftId: localShiftId }),
                    { ...expected, expectedShiftId: localShiftId },
                    { requireCashier: true }
                );
                if (historical.status === OPEN_SHIFT_STATUS) {
                    shiftResolution = {
                        shiftState: 'local_stale',
                        readinessCode: 'local_shift_requires_reconciliation',
                        providerShiftId: localShiftId,
                        localShiftMatched: false,
                        providerStatus: historical.status
                    };
                } else {
                    shiftResolution = {
                        ...resolveProviderShiftReadiness({ providerShift: historical, localShift: scope.shift }),
                        providerStatus: historical.status
                    };
                }
            } catch (error) {
                if (!(error instanceof CheckboxClientError && error.status === 404)) throw error;
                shiftResolution = resolveProviderShiftReadiness({ providerShift: null, localShift: scope.shift });
            }
        } else {
            shiftResolution = resolveProviderShiftReadiness({ providerShift: null, localShift: scope.shift });
        }
    }
    const latencyMs = millisBetween(startedAt, Date.now());
    const permissionDetails = paymentPermissionSnapshotDetails({ permissions: providerReadiness.permissions }, normalizedTender);
    const shiftState = shiftResolution.shiftState;
    const providerShiftId = shiftResolution.providerShiftId;
    const state = {
        checkboxIntegrationEnabled: true,
        localMappingReady: true,
        runtimeSecretsResolvable: true,
        providerIdentityVerified: true,
        registerActive: true,
        cashierReady: true,
        signatureCertificateReady: true,
        taxMappingReady: scope.paymentTaxContext ? true : scope.tax?.ready === true,
        providerUnavailable: false,
        blockingFiscalIncident: Number(scope.blockingClosedShiftSaleCount) > 0,
        staleReadiness: false,
        shiftState,
        readinessCode: Number(scope.blockingClosedShiftSaleCount) > 0
            ? 'paid_sale_closed_shift_reconciliation_required'
            : shiftResolution.readinessCode,
        providerShiftId,
        providerShiftStatus: shiftResolution.providerStatus || null,
        checkedAt: nowIso(now),
        expiresAt: readinessExpiresAt(now).toISOString(),
        latencyMs,
        paymentPermissionWarning: permissionDetails.warning,
        unreportedPaymentPermissions: permissionDetails.unreported,
        requiredTender: normalizedTender
    };
    state.integrationReady = deriveIntegrationReady(state);
    return {
        state,
        details: sanitizedProviderReadinessDetails({
            providerReadiness,
            permissionDetails,
            normalizedTender,
            unreportedPermissionPolicy,
            shiftResolution,
            paymentTaxContext: scope.paymentTaxContext
        })
    };
}

function providerReadinessProbeKey(scope, { requiredTender = null } = {}) {
    const credentialRefs = fiscalCredentialRefs(scope.mapping, scope.binding);
    return fingerprint({
        fiscalProfileId: scope.mapping?.fiscal_profile_id || null,
        fiscalLocationId: scope.mapping?.fiscal_location_id || null,
        fiscalRegisterId: scope.mapping?.fiscal_register_id || null,
        fiscalConfigurationHash: scope.configHash || null,
        registerCredentialRef: credentialRefs.registerCredentialRef,
        cashierCredentialRef: credentialRefs.cashierCredentialRef,
        providerCashierId: scope.binding?.provider_cashier_id || null,
        localShiftId: scope.shift?.id || null,
        localShiftStatus: scope.shift?.status || null,
        localShiftLifecycle: scope.shift?.lifecycle_stage || null,
        providerShiftId: scope.shift?.provider_shift_id || null,
        requiredTender: normalizeReadinessTender(requiredTender)
    });
}

async function probeProviderSingleFlight(scope, options = {}, executeProbe = probeProvider) {
    const singleFlightKey = providerReadinessProbeKey(scope, options);
    const existing = READINESS_PROBE_IN_FLIGHT.get(singleFlightKey);
    if (existing) return existing;
    const runProbe = Promise.resolve().then(() => executeProbe(scope, options));
    READINESS_PROBE_IN_FLIGHT.set(singleFlightKey, runProbe);
    try {
        return await runProbe;
    } finally {
        if (READINESS_PROBE_IN_FLIGHT.get(singleFlightKey) === runProbe) {
            READINESS_PROBE_IN_FLIGHT.delete(singleFlightKey);
        }
    }
}

function normalizeFiscalScopeValue(value, code, label) {
    const text = String(value ?? '').trim().toLowerCase();
    if (!text) {
        throw new PaymentReadinessError(code, `${label} is required`, { status: 422 });
    }
    if (!/^[a-z0-9_:-]+$/.test(text)) {
        throw new PaymentReadinessError(`${code}_invalid`, `${label} is invalid`, { status: 422 });
    }
    return text;
}

function normalizeFiscalProfileKey(value) {
    const raw = normalizeFiscalScopeValue(value, 'fiscal_crm_profile_required', 'CRM fiscal profile');
    const normalized = normalizeKnownBusinessContext(raw);
    if (!normalized) {
        throw new PaymentReadinessError('fiscal_crm_profile_invalid', 'CRM fiscal profile is unknown', {
            status: 422,
            details: { crmProfileKey: raw }
        });
    }
    return normalized;
}

function normalizeFiscalScope({ crmProfileKey, locationAlias, registerAlias } = {}) {
    return {
        crmProfileKey: normalizeFiscalProfileKey(crmProfileKey),
        locationAlias: normalizeFiscalScopeValue(locationAlias, 'fiscal_location_alias_required', 'Fiscal location alias'),
        registerAlias: normalizeFiscalScopeValue(registerAlias, 'fiscal_register_alias_required', 'Fiscal register alias')
    };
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
    const savepoint = 'payment_readiness_event_publish';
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

async function loadReadinessState({
    dbPool = pool,
    user,
    cashierBindingId = null,
    crmProfileKey,
    locationAlias,
    registerAlias,
    action = 'payments.view',
    authorizationCrmProfileKey = null,
    tender = null,
    requiredTender = null,
    env = process.env
} = {}) {
    const normalizedTender = normalizeReadinessTender(requiredTender || tender);
    return withTransaction(dbPool, async client => {
        const checkboxIntegrationEnabled = isCheckboxIntegrationEnabled(env);
        const scope = await loadScope(client, {
            user,
            cashierBindingId,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action,
            authorizationCrmProfileKey,
            requireUserAuthorization: true
        });
        const paymentAcceptanceEnabled = isCheckboxPaymentAcceptanceEnabled(env)
            && scope.mapping?.acceptance_enabled === true;
        let runtimeConfig = null;
        let runtimeConfigError = null;
        if (scope.mapping && checkboxIntegrationEnabled && scope.mapping.feature_enabled === true && scope.binding) {
            try {
                const credentialRefs = assertCompleteFiscalCredentialRefs(scope.mapping, scope.binding);
                runtimeConfig = loadCheckboxRuntimeConfig({
                    env,
                    credentialRef: credentialRefs.cashierCredentialRef,
                    licenseRef: credentialRefs.registerCredentialRef,
                    expectedIsTest: scope.mapping.register_expected_is_test
                });
                assertRuntimeConfigMatchesMapping(scope.mapping, runtimeConfig);
            } catch (error) {
                runtimeConfigError = publicError(error);
            }
        }
        scope.runtimeConfig = runtimeConfig;
        scope.configHash = runtimeConfig ? buildFiscalConfigurationSnapshot({ mapping: scope.mapping, binding: scope.binding, runtimeConfig }).hash : null;
        const local = baseReadiness({
            checkboxIntegrationEnabled,
            paymentAcceptanceEnabled,
            mapping: scope.mapping,
            matches: scope.matches,
            binding: scope.binding,
            tax: scope.tax,
            shift: scope.shift,
            blockingClosedShiftSaleCount: scope.blockingClosedShiftSaleCount,
            runtimeConfig,
            runtimeConfigError
        });
        const withConnection = readiness => ({
            ...readiness,
            connection: describeCheckboxConnection({
                env,
                mapping: scope.mapping,
                matches: scope.matches,
                binding: scope.binding,
                tax: scope.tax,
                readiness
            })
        });
        if (!scope.mapping || !runtimeConfig || !canProbeProviderReadiness(local)) {
            return withConnection({
                ...local,
                requiredTender: normalizedTender,
                fiscalProfileId: scope.mapping ? Number(scope.mapping.fiscal_profile_id) : null,
                fiscalLocationId: scope.mapping ? Number(scope.mapping.fiscal_location_id) : null,
                fiscalRegisterId: scope.mapping ? Number(scope.mapping.fiscal_register_id) : null,
                readinessSnapshot: null
            });
        }
        const latest = await loadLatestReadinessSnapshot(client, scope);
        const serialized = serializeReadinessSnapshot(latest);
        if (!serialized) {
            return withConnection({
                ...local,
                readinessCode: 'readiness_missing',
                requiredTender: normalizedTender,
                fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
                fiscalLocationId: Number(scope.mapping.fiscal_location_id),
                fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
                readinessSnapshot: null
            });
        }
        const staleReadiness = serialized.staleReadiness === true;
        const cachedShift = reconcileCachedShiftReadiness(latest, scope.shift);
        const testModeMismatch = serialized.expectedIsTest !== runtimeConfig.expectedIsTest;
        const permissionPolicy = resolveUnreportedPaymentPermissionPolicy({
            env,
            expectedIsTest: runtimeConfig.expectedIsTest
        });
        const permissionDetails = paymentPermissionSnapshotDetails(serialized.result, normalizedTender);
        const permissionBlocked = paymentPermissionBlockedByPolicy(permissionDetails, permissionPolicy);
        const merged = {
            ...local,
            ...serialized,
            requiredTender: normalizedTender,
            checkboxIntegrationEnabled,
            paymentAcceptanceEnabled,
            localMappingReady: local.localMappingReady,
            runtimeSecretsResolvable: local.runtimeSecretsResolvable,
            registerActive: local.registerActive,
            taxMappingReady: local.taxMappingReady,
            blockingFiscalIncident: local.blockingFiscalIncident,
            staleReadiness: staleReadiness || !cachedShift.matches,
            shiftState: cachedShift.shiftState,
            readinessCode: testModeMismatch
                ? 'checkbox_expected_is_test_mismatch'
                : local.blockingFiscalIncident
                    ? 'paid_sale_closed_shift_reconciliation_required'
                    : !cachedShift.matches
                        ? cachedShift.readinessCode
                : staleReadiness
                    ? 'readiness_stale'
                    : permissionBlocked
                        ? permissionDetails.blockingCode
                        : serialized.readinessCode,
            paymentPermissionWarning: permissionDetails.warning,
            unreportedPaymentPermissions: permissionDetails.unreported,
            deniedPaymentPermissions: permissionDetails.denied,
            integrationReady: false,
            fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
            fiscalLocationId: Number(scope.mapping.fiscal_location_id),
            fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
            readinessSnapshot: serialized
        };
        return withConnection(applyPaymentAcceptanceGate(merged, {
            providerReady: !testModeMismatch
                && cachedShift.matches
                && !permissionBlocked
                && deriveIntegrationReady(merged)
        }));
    });
}

async function probeCheckboxReadiness({
    dbPool = pool,
    user = null,
    cashierBindingId = null,
    crmProfileKey,
    locationAlias,
    registerAlias,
    action = 'payments.view',
    authorizationCrmProfileKey = null,
    env = process.env,
    fetchImpl,
    now = new Date(),
    force = false,
    tender = null,
    requiredTender = null
} = {}) {
    const normalizedTender = normalizeReadinessTender(requiredTender || tender);
    const { scope, local } = await prepareReadinessScope({
        dbPool,
        user,
        cashierBindingId,
        crmProfileKey,
        locationAlias,
        registerAlias,
        action,
        authorizationCrmProfileKey,
        requireUserAuthorization: Boolean(user),
        env,
        now
    });
    if (!scope.mapping || !scope.runtimeConfig || !canProbeProviderReadiness(local)) {
        return withTransaction(dbPool, async client => {
            const inserted = scope.mapping ? await insertReadinessSnapshot(client, scope, local, { reason: local.readinessCode }) : null;
            return { ...local, requiredTender: normalizedTender, readinessSnapshot: serializeReadinessSnapshot(inserted) };
        });
    }
    const latest = await withTransaction(dbPool, async client => loadLatestReadinessSnapshot(client, scope));
    const serializedLatest = serializeReadinessSnapshot(latest);
    if (!force && serializedLatest && serializedLatest.staleReadiness !== true) {
        const cachedShift = reconcileCachedShiftReadiness(latest, scope.shift);
        const permissionPolicy = resolveUnreportedPaymentPermissionPolicy({
            env,
            expectedIsTest: scope.runtimeConfig.expectedIsTest
        });
        const permissionDetails = paymentPermissionSnapshotDetails(serializedLatest.result, normalizedTender);
        const permissionBlocked = paymentPermissionBlockedByPolicy(permissionDetails, permissionPolicy);
        return applyPaymentAcceptanceGate({
            ...local,
            ...serializedLatest,
            requiredTender: normalizedTender,
            checkboxIntegrationEnabled: local.checkboxIntegrationEnabled,
            paymentAcceptanceEnabled: local.paymentAcceptanceEnabled,
            localMappingReady: local.localMappingReady,
            runtimeSecretsResolvable: local.runtimeSecretsResolvable,
            registerActive: local.registerActive,
            taxMappingReady: local.taxMappingReady,
            blockingFiscalIncident: local.blockingFiscalIncident,
            staleReadiness: !cachedShift.matches,
            shiftState: cachedShift.shiftState,
            readinessCode: local.blockingFiscalIncident
                ? 'paid_sale_closed_shift_reconciliation_required'
                : !cachedShift.matches
                    ? cachedShift.readinessCode
                : permissionBlocked
                    ? permissionDetails.blockingCode
                    : serializedLatest.readinessCode,
            paymentPermissionWarning: permissionDetails.warning,
            unreportedPaymentPermissions: permissionDetails.unreported,
            deniedPaymentPermissions: permissionDetails.denied,
            readinessSnapshot: serializedLatest,
            cached: true
        }, {
            providerReady: cachedShift.matches
                && !permissionBlocked
                && deriveIntegrationReady({
                    ...local,
                    ...serializedLatest,
                    staleReadiness: false,
                    shiftState: cachedShift.shiftState
                })
        });
    }
    let result;
    try {
        result = await probeProviderSingleFlight(scope, { fetchImpl, now, env, requiredTender: normalizedTender });
    } catch (error) {
        const info = publicError(error);
        const providerUnavailable = info.retryable === true || info.unknown === true || info.status >= 500 || /timeout|network|fetch|aborted/i.test(info.message);
        result = {
            state: {
                ...local,
                readinessCode: providerUnavailable ? 'provider_unavailable' : info.code,
                providerUnavailable,
                staleReadiness: false,
                integrationReady: false,
                requiredTender: normalizedTender,
                paymentPermissionWarning: Array.isArray(info.details?.unreported) && info.details.unreported.length
                    ? 'permission_unreported'
                    : null,
                unreportedPaymentPermissions: Array.isArray(info.details?.unreportedPayment)
                    ? info.details.unreportedPayment
                    : (Array.isArray(info.details?.unreported) ? info.details.unreported.filter(key => key !== 'sales') : []),
                deniedPaymentPermissions: Array.isArray(info.details?.denied) ? info.details.denied : [],
                latencyMs: null
            },
            details: { error: info }
        };
    }
    const persisted = await withTransaction(dbPool, async client => {
        const contextualState = {
            ...result.state,
            fiscalProfileId: Number(scope.mapping?.fiscal_profile_id || 0) || null,
            fiscalLocationId: Number(scope.mapping?.fiscal_location_id || 0) || null,
            fiscalRegisterId: Number(scope.mapping?.fiscal_register_id || 0) || null,
            fiscalConfigurationHash: scope.configHash || null,
            fiscalTaxFingerprint: scope.paymentTaxContext?.fingerprint || null,
            expectedIsTest: scope.runtimeConfig?.expectedIsTest ?? null,
            requiredTender: normalizedTender
        };
        const portalSync = await syncPortalClosedShift(
            client,
            scope,
            contextualState.providerShiftStatus,
            contextualState.providerShiftId
        );
        if ((portalSync?.blockedPreSubmitSales || 0) > 0 || (portalSync?.activePreSubmitSales || 0) > 0) {
            contextualState.blockingFiscalIncident = true;
            contextualState.integrationReady = false;
            contextualState.readinessCode = 'paid_sale_closed_shift_reconciliation_required';
        }
        const inserted = await insertReadinessSnapshot(client, scope, contextualState, result.details);
        if (contextualState.integrationReady === true) {
            await resolveOperationalIncidents(client, {
                fiscalProfileId: scope.mapping?.fiscal_profile_id,
                fiscalRegisterId: scope.mapping?.fiscal_register_id,
                incidentTypes: ['checkbox.readiness_probe_failed', 'checkbox.provider_unavailable'],
                reason: 'readiness_probe_recovered'
            });
        } else if (result.state.providerUnavailable === true || result.state.readinessCode === 'provider_unavailable') {
            await upsertOperationalIncident(client, {
                fiscalProfileId: scope.mapping?.fiscal_profile_id,
                fiscalRegisterId: scope.mapping?.fiscal_register_id,
                severity: 'warning',
                incidentType: 'checkbox.provider_unavailable',
                idempotencyKey: `checkbox.provider_unavailable:${scope.mapping?.fiscal_profile_id}:${scope.mapping?.fiscal_register_id}`,
                details: { readiness_code: result.state.readinessCode, sanitized: true }
            });
        }
        return {
            state: applyPaymentAcceptanceGate({
                ...contextualState,
                paymentAcceptanceEnabled: local.paymentAcceptanceEnabled,
                readinessSnapshot: serializeReadinessSnapshot(inserted)
            }),
            recoveryQueued: portalSync?.recoveryQueued === true
        };
    });
    if (persisted.recoveryQueued) {
        requestPaymentOutboxWakeup({ batchSize: 1, reason: 'provider_closed_shift_recovery' });
    }
    return persisted.state;
}

function readinessFailureStatus(readinessCode) {
    return [
        'global_integration_disabled',
        'credentials_missing',
        'provider_unavailable',
        'readiness_stale',
        'readiness_missing',
        'checkbox_expected_is_test_mismatch'
    ].includes(readinessCode) ? 503 : 409;
}

function throwPaymentReadinessError(state = {}) {
    const contextReasons = Array.isArray(state.contextMismatchReasons)
        ? state.contextMismatchReasons.map(value => String(value || '').trim()).filter(Boolean)
        : [];
    const message = state.readinessCode === 'readiness_context_changed' && contextReasons.length
        ? `Checkbox readiness context changed: ${contextReasons.join(', ')}`
        : 'Checkbox is not ready for payment confirmation';
    throw new PaymentReadinessError(state.readinessCode || 'checkbox_not_ready', message, {
        status: readinessFailureStatus(state.readinessCode),
        details: {
            readinessCode: state.readinessCode,
            shiftState: state.shiftState,
            staleReadiness: state.staleReadiness,
            providerUnavailable: state.providerUnavailable,
            contextMismatchReasons: contextReasons,
                paymentPermissionWarning: state.paymentPermissionWarning || null,
                unreportedPaymentPermissions: Array.isArray(state.unreportedPaymentPermissions)
                    ? state.unreportedPaymentPermissions
                    : [],
                deniedPaymentPermissions: Array.isArray(state.deniedPaymentPermissions)
                    ? state.deniedPaymentPermissions
                    : [],
                requiredTender: normalizeReadinessTender(state.requiredTender || null)
        }
    });
}

async function assertFreshPaymentReadiness({
    dbPool = pool,
    user,
    cashierUserId = null,
    cashierBindingId = null,
    fiscalProfileId,
    fiscalLocationId,
    fiscalRegisterId,
    paymentOrderId,
    crmProfileKey,
    locationAlias,
    registerAlias,
    action = 'payments.confirm_received',
    authorizationCrmProfileKey = null,
    tender,
    env = process.env,
    fetchImpl,
    now = new Date()
} = {}) {
    const requiredTender = normalizeReadinessTender(tender);
    if (!requiredTender) {
        throw new PaymentReadinessError('payment_tender_required', 'Tender is required for payment readiness', { status: 422 });
    }
    const { scope, local } = await prepareReadinessScope({
        dbPool,
        user,
        cashierUserId,
        cashierBindingId,
        crmProfileKey,
        locationAlias,
        registerAlias,
        action,
        authorizationCrmProfileKey,
        requireUserAuthorization: true,
        paymentOrderId,
        env,
        now
    });
    if (fiscalProfileId && Number(scope.mapping?.fiscal_profile_id || 0) !== Number(fiscalProfileId)) {
        throw new PaymentReadinessError('readiness_wrong_fiscal_profile', 'Checkbox readiness is not scoped to the payment fiscal profile', { status: 409 });
    }
    if (fiscalLocationId && Number(scope.mapping?.fiscal_location_id || 0) !== Number(fiscalLocationId)) {
        throw new PaymentReadinessError('readiness_wrong_fiscal_location', 'Checkbox readiness is not scoped to the payment fiscal location', { status: 409 });
    }
    if (fiscalRegisterId && Number(scope.mapping?.fiscal_register_id || 0) !== Number(fiscalRegisterId)) {
        throw new PaymentReadinessError('readiness_wrong_fiscal_register', 'Checkbox readiness is not scoped to the payment fiscal register', { status: 409 });
    }
    if (!scope.mapping || !scope.runtimeConfig || !canProbeProviderReadiness(local)) {
        throwPaymentReadinessError(local);
    }

    let providerResult;
    try {
        providerResult = await probeProvider(scope, { fetchImpl, now, env, requiredTender });
    } catch (error) {
        const info = publicError(error);
        const providerUnavailable = info.retryable === true
            || info.unknown === true
            || info.status >= 500
            || /timeout|network|fetch|aborted/i.test(info.message);
        throwPaymentReadinessError({
            ...local,
            readinessCode: providerUnavailable ? 'provider_unavailable' : info.code,
            providerUnavailable,
            staleReadiness: false
        });
    }
    const state = {
        ...local,
        ...providerResult.state,
        fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
        fiscalLocationId: Number(scope.mapping.fiscal_location_id),
        fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
        fiscalConfigurationHash: scope.configHash,
        fiscalTaxFingerprint: scope.paymentTaxContext?.fingerprint || null,
        expectedIsTest: scope.runtimeConfig.expectedIsTest,
        requiredTender,
        details: providerResult.details
    };
    const readyState = finalizeFreshReadiness(state);
    if (!readyState.integrationReady) throwPaymentReadinessError(readyState);
    return readyState;
}

async function assertPaymentReadiness({
    dbPool = pool,
    client = null,
    user,
    cashierUserId = null,
    cashierBindingId = null,
    fiscalProfileId,
    fiscalLocationId,
    fiscalRegisterId,
    paymentOrderId = null,
    crmProfileKey,
    locationAlias,
    registerAlias,
    action = 'payments.confirm_received',
    authorizationCrmProfileKey = null,
    env = process.env,
    tender = null,
    freshProviderReadiness = null,
    expectedFiscalConfigurationHash = null,
    requirePaymentAcceptance = true
} = {}) {
    const run = async queryable => {
        const requiredTender = normalizeReadinessTender(tender);
        const checkboxIntegrationEnabled = isCheckboxIntegrationEnabled(env);
        const lockConfiguration = Boolean(client && freshProviderReadiness);
        const scope = await loadScope(queryable, {
            user,
            cashierUserId,
            cashierBindingId,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action,
            authorizationCrmProfileKey,
            requireUserAuthorization: true,
            lockConfiguration
        });
        const paymentAcceptanceEnabled = isCheckboxPaymentAcceptanceEnabled(env)
            && scope.mapping?.acceptance_enabled === true;
        const readinessPaymentAcceptanceEnabled = requirePaymentAcceptance ? paymentAcceptanceEnabled : true;
        let runtimeConfig = null;
        let runtimeConfigError = null;
        if (scope.mapping && checkboxIntegrationEnabled && scope.mapping.feature_enabled === true && scope.binding) {
            try {
                const credentialRefs = assertCompleteFiscalCredentialRefs(scope.mapping, scope.binding);
                runtimeConfig = loadCheckboxRuntimeConfig({
                    env,
                    credentialRef: credentialRefs.cashierCredentialRef,
                    licenseRef: credentialRefs.registerCredentialRef,
                    expectedIsTest: scope.mapping.register_expected_is_test
                });
                assertRuntimeConfigMatchesMapping(scope.mapping, runtimeConfig);
            } catch (error) {
                runtimeConfigError = publicError(error);
            }
        }
        scope.runtimeConfig = runtimeConfig;
        scope.configHash = runtimeConfig ? buildFiscalConfigurationSnapshot({ mapping: scope.mapping, binding: scope.binding, runtimeConfig }).hash : null;
        scope.paymentTaxContext = scope.mapping && paymentOrderId
            ? await loadPaymentOrderTaxContext(queryable, {
                paymentOrderId,
                fiscalProfileId: scope.mapping.fiscal_profile_id,
                fiscalRegisterId: scope.mapping.fiscal_register_id,
                crmProfileKey: scope.mapping.crm_profile_key,
                lockConfiguration
            })
            : null;
        if (scope.paymentTaxContext) {
            scope.tax = {
                ready: true,
                activeCodes: scope.paymentTaxContext.items.map(item => item.itemCode),
                mappedCodes: scope.paymentTaxContext.items.map(item => item.itemCode),
                missingCodes: [],
                providerTaxIds: scope.paymentTaxContext.providerTaxIds
            };
        }
        const local = baseReadiness({
            checkboxIntegrationEnabled,
            paymentAcceptanceEnabled: readinessPaymentAcceptanceEnabled,
            mapping: scope.mapping,
            matches: scope.matches,
            binding: scope.binding,
            tax: scope.tax,
            shift: scope.shift,
            blockingClosedShiftSaleCount: scope.blockingClosedShiftSaleCount,
            runtimeConfig,
            runtimeConfigError
        });
        let state = local;
        if (scope.mapping) {
            state = {
                ...state,
                fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
                fiscalLocationId: Number(scope.mapping.fiscal_location_id),
                fiscalRegisterId: Number(scope.mapping.fiscal_register_id)
            };
        }
        if (scope.mapping && runtimeConfig && local.readinessCode === 'ready' && freshProviderReadiness) {
            const permissionPolicy = resolveUnreportedPaymentPermissionPolicy({
                env,
                expectedIsTest: runtimeConfig.expectedIsTest
            });
            const permissionDetails = paymentPermissionSnapshotDetails(
                { permissions: freshProviderReadiness.details?.permissions },
                requiredTender
            );
            const staleReadiness = freshProviderReadiness.staleReadiness === true
                || !freshProviderReadiness.expiresAt
                || Date.parse(freshProviderReadiness.expiresAt) <= Date.now();
            const contextMismatchReasons = [];
            if (Number(freshProviderReadiness.fiscalProfileId || 0) !== Number(scope.mapping.fiscal_profile_id)) contextMismatchReasons.push('fiscal_profile');
            if (Number(freshProviderReadiness.fiscalLocationId || 0) !== Number(scope.mapping.fiscal_location_id)) contextMismatchReasons.push('fiscal_location');
            if (Number(freshProviderReadiness.fiscalRegisterId || 0) !== Number(scope.mapping.fiscal_register_id)) contextMismatchReasons.push('fiscal_register');
            if (String(freshProviderReadiness.fiscalConfigurationHash || '') !== String(scope.configHash || '')) contextMismatchReasons.push('fiscal_configuration');
            if (expectedFiscalConfigurationHash != null
                && String(expectedFiscalConfigurationHash) !== String(scope.configHash || '')) contextMismatchReasons.push('expected_fiscal_configuration');
            if (String(freshProviderReadiness.fiscalTaxFingerprint || '') !== String(scope.paymentTaxContext?.fingerprint || '')) contextMismatchReasons.push('fiscal_tax');
            if (!freshShiftContextMatches(scope.shift, freshProviderReadiness)) contextMismatchReasons.push('shift');
            if (freshProviderReadiness.expectedIsTest !== runtimeConfig.expectedIsTest) contextMismatchReasons.push('is_test');
            if (normalizeReadinessTender(freshProviderReadiness.requiredTender) !== requiredTender) contextMismatchReasons.push('tender');
            const contextMismatch = contextMismatchReasons.length > 0;
            const providerProbeReady = freshProviderReadiness.providerReady === true;
            const permissionBlocked = paymentPermissionBlockedByPolicy(permissionDetails, permissionPolicy);
            state = {
                ...local,
                ...freshProviderReadiness,
                checkboxIntegrationEnabled,
                paymentAcceptanceEnabled,
                localMappingReady: local.localMappingReady,
                runtimeSecretsResolvable: local.runtimeSecretsResolvable,
                registerActive: local.registerActive,
                taxMappingReady: local.taxMappingReady,
                staleReadiness,
                readinessCode: !providerProbeReady
                    ? freshProviderReadiness.readinessCode
                    : contextMismatch
                    ? 'readiness_context_changed'
                    : staleReadiness
                        ? 'readiness_stale'
                        : permissionBlocked
                            ? permissionDetails.blockingCode
                            : freshProviderReadiness.readinessCode,
                paymentPermissionWarning: permissionDetails.warning,
                unreportedPaymentPermissions: permissionDetails.unreported,
                deniedPaymentPermissions: permissionDetails.denied,
                contextMismatchReasons,
                integrationReady: false,
                fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
                fiscalLocationId: Number(scope.mapping.fiscal_location_id),
                fiscalRegisterId: Number(scope.mapping.fiscal_register_id)
            };
            state.integrationReady = !providerProbeReady || contextMismatch || staleReadiness || permissionBlocked
                ? false
                : deriveIntegrationReady(state);
        } else if (scope.mapping && runtimeConfig && local.readinessCode === 'ready') {
            const latest = await loadLatestReadinessSnapshot(queryable, scope);
            const serialized = serializeReadinessSnapshot(latest);
            if (!serialized) {
                state = {
                    ...state,
                    readinessCode: 'readiness_missing',
                    integrationReady: false
                };
            } else {
                const staleReadiness = serialized.staleReadiness === true;
                if (serialized.expectedIsTest !== runtimeConfig.expectedIsTest) {
                    state = {
                        ...local,
                        readinessCode: 'checkbox_expected_is_test_mismatch',
                        integrationReady: false,
                        staleReadiness,
                        fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
                        fiscalLocationId: Number(scope.mapping.fiscal_location_id),
                        fiscalRegisterId: Number(scope.mapping.fiscal_register_id)
                    };
                } else {
                    const cachedShift = reconcileCachedShiftReadiness(latest, scope.shift);
                    const permissionPolicy = resolveUnreportedPaymentPermissionPolicy({
                        env,
                        expectedIsTest: runtimeConfig.expectedIsTest
                    });
                    const permissionDetails = paymentPermissionSnapshotDetails(serialized.result, requiredTender);
                    const permissionBlocked = paymentPermissionBlockedByPolicy(permissionDetails, permissionPolicy);
                    state = {
                        ...local,
                        ...serialized,
                        checkboxIntegrationEnabled,
                        localMappingReady: local.localMappingReady,
                        runtimeSecretsResolvable: local.runtimeSecretsResolvable,
                        registerActive: local.registerActive,
                        taxMappingReady: local.taxMappingReady,
                        staleReadiness: staleReadiness || !cachedShift.matches,
                        shiftState: cachedShift.shiftState,
                        readinessCode: !cachedShift.matches
                            ? cachedShift.readinessCode
                            : staleReadiness
                            ? 'readiness_stale'
                            : permissionBlocked
                                ? permissionDetails.blockingCode
                                : serialized.readinessCode,
                        paymentPermissionWarning: permissionDetails.warning,
                        unreportedPaymentPermissions: permissionDetails.unreported,
                        deniedPaymentPermissions: permissionDetails.denied,
                        integrationReady: false,
                        fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
                        fiscalLocationId: Number(scope.mapping.fiscal_location_id),
                        fiscalRegisterId: Number(scope.mapping.fiscal_register_id)
                    };
                    state.integrationReady = !cachedShift.matches || permissionBlocked
                        ? false
                        : deriveIntegrationReady(state);
                }
            }
        }
        if (fiscalProfileId && Number(state.fiscalProfileId || 0) !== Number(fiscalProfileId)) {
            throw new PaymentReadinessError('readiness_wrong_fiscal_profile', 'Checkbox readiness is not scoped to the payment fiscal profile', { status: 409 });
        }
        if (fiscalLocationId && Number(state.fiscalLocationId || 0) !== Number(fiscalLocationId)) {
            throw new PaymentReadinessError('readiness_wrong_fiscal_location', 'Checkbox readiness is not scoped to the payment fiscal location', { status: 409 });
        }
        if (fiscalRegisterId && Number(state.fiscalRegisterId || 0) !== Number(fiscalRegisterId)) {
            throw new PaymentReadinessError('readiness_wrong_fiscal_register', 'Checkbox readiness is not scoped to the payment fiscal register', { status: 409 });
        }
        const providerReady = state.integrationReady === true;
        if (!providerReady) throwPaymentReadinessError(state);
        if (action === 'payments.create' && isShiftFromPreviousDay(scope.shift)) {
            throw new PaymentReadinessError(
                'shift_from_previous_day',
                'The open fiscal shift belongs to a previous day; close it before a new sale',
                { status: 409, details: { fiscalShiftId: Number(scope.shift.id) } }
            );
        }
        if (!requirePaymentAcceptance) {
            return {
                ...state,
                paymentAcceptanceEnabled,
                providerReady,
                integrationReady: providerReady && paymentAcceptanceEnabled
            };
        }
        return state;
    };
    if (client) return run(client);
    return withTransaction(dbPool, run);
}

async function listUnresolvedPaymentOrders({
    dbPool = pool,
    user,
    crmProfileKey,
    locationAlias,
    registerAlias,
    authorizationCrmProfileKey = null,
    page = 1,
    pageSize = 50,
    cursor = null,
    snapshotRevision = null
} = {}) {
    const pagination = normalizeUnresolvedPagination({ page, pageSize, cursor, snapshotRevision });
    return withTransaction(dbPool, async client => {
        const scope = await loadScope(client, {
            user,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action: 'payments.view',
            authorizationCrmProfileKey,
            requireUserAuthorization: true,
            requireFiscalBinding: false
        });
        if (!scope.mapping) {
            throw new PaymentReadinessError('mapping_missing', 'Fiscal profile/register mapping is missing', { status: 409 });
        }
        const currentUserId = Number(user?.id || 0);
        const result = await client.query(
            `WITH latest_job AS (
                 SELECT DISTINCT ON (payment_order_id)
                        payment_order_id,
                        id,
                        job_type,
                        status,
                        attempts,
                        max_attempts,
                        last_error_code,
                        next_run_at
                   FROM payment_outbox_jobs
                  WHERE fiscal_profile_id = $1
                    AND payment_order_id IS NOT NULL
                    AND job_type IN ('receipt_sell', 'receipt_status_lookup')
                  ORDER BY payment_order_id, created_at DESC, id DESC
             ), unresolved_orders AS (
                 SELECT
                     po.id,
                     po.order_key,
                     po.cashier_user_id,
                     po.created_by_user_id,
                     po.payment_status,
                     po.fiscal_status,
                     po.total_amount_minor,
                     po.currency,
                     po.created_at,
                     po.confirmed_at,
                     fo.id AS fiscal_operation_id,
                     fo.provider_operation_id,
                     fo.status AS fiscal_operation_status,
                     job.id AS outbox_job_id,
                     job.job_type,
                     job.status AS outbox_status,
                     job.attempts,
                     job.max_attempts,
                     job.last_error_code,
                     job.next_run_at
                   FROM payment_orders po
                   LEFT JOIN fiscal_operations fo
                     ON fo.payment_order_id = po.id
                    AND fo.fiscal_profile_id = po.fiscal_profile_id
                    AND fo.operation_type = 'sale'
                   LEFT JOIN latest_job job ON job.payment_order_id = po.id
                  WHERE po.fiscal_profile_id = $1
                    AND po.fiscal_register_id = $2
                    AND po.payment_status = 'confirmed'
                    AND (
                        po.fiscal_status = ANY($3::text[])
                        OR job.status IN ('failed', 'dead', 'claimed', 'running')
                        OR fo.status IN ('pending', 'unknown', 'failed')
                    )
             ), queue_meta AS (
                 SELECT COUNT(*)::integer AS register_count,
                        COUNT(*) FILTER (WHERE COALESCE(created_by_user_id, cashier_user_id) = $4)::integer AS my_count,
                        md5(CONCAT(
                            $1::text,
                            ':',
                            $2::text,
                            ':',
                            COALESCE(string_agg(
                                CONCAT_WS(
                                    ':',
                                    id::text,
                                    payment_status,
                                    fiscal_status,
                                    COALESCE(fiscal_operation_id::text, ''),
                                    COALESCE(fiscal_operation_status, ''),
                                    COALESCE(outbox_job_id::text, ''),
                                    COALESCE(outbox_status, '')
                                ),
                                ',' ORDER BY id DESC
                            ), '')
                        )) AS snapshot_revision,
                        COALESCE(BOOL_OR(id = $5::bigint), false) AS cursor_present,
                        COUNT(*) FILTER (
                            WHERE $5::bigint IS NOT NULL
                              AND id >= $5::bigint
                        )::integer AS cursor_rank
                   FROM unresolved_orders
             ), page_candidates AS (
                 SELECT *
                   FROM unresolved_orders
                  WHERE $5::bigint IS NULL OR id < $5::bigint
                  ORDER BY id DESC
                  LIMIT ($6::integer + 1)
             )
             SELECT
                 meta.register_count,
                 meta.my_count,
                 meta.snapshot_revision,
                 meta.cursor_present,
                 meta.cursor_rank,
                 candidate.id AS payment_order_id,
                 candidate.order_key,
                 candidate.cashier_user_id,
                 candidate.created_by_user_id,
                 candidate.payment_status,
                 candidate.fiscal_status,
                 candidate.total_amount_minor,
                 candidate.currency,
                 candidate.created_at,
                 candidate.confirmed_at,
                 candidate.fiscal_operation_id,
                 candidate.provider_operation_id,
                 candidate.fiscal_operation_status,
                 candidate.outbox_job_id,
                 candidate.job_type,
                 candidate.outbox_status,
                 candidate.attempts,
                 candidate.max_attempts,
                 candidate.last_error_code,
                 candidate.next_run_at,
                 stuck.details->>'error_code' AS stuck_reason
                FROM queue_meta meta
                LEFT JOIN page_candidates candidate ON TRUE
                LEFT JOIN fiscal_operational_incidents stuck
                  ON stuck.payment_order_id = candidate.id
                 AND stuck.fiscal_profile_id = $1
                 AND stuck.incident_type = 'fiscal.receipt_stuck'
                 AND stuck.status <> 'resolved'
               ORDER BY candidate.id DESC NULLS LAST`,
            [
                scope.mapping.fiscal_profile_id,
                scope.mapping.fiscal_register_id,
                UNRESOLVED_FISCAL_STATUSES,
                currentUserId,
                pagination.cursor || null,
                pagination.pageSize
            ]
        );
        const metadata = result.rows[0] || {};
        const registerCount = Number(metadata.register_count || 0);
        const myCount = Number(metadata.my_count || 0);
        const currentSnapshotRevision = String(metadata.snapshot_revision || '');
        if (!/^[0-9a-f]{32}$/.test(currentSnapshotRevision)) {
            throw new PaymentReadinessError('unresolved_snapshot_invalid', 'Unresolved queue snapshot could not be established', { status: 503 });
        }
        if (pagination.snapshotRevision && pagination.snapshotRevision !== currentSnapshotRevision) {
            throw new PaymentReadinessError(
                'unresolved_snapshot_changed',
                'Unresolved queue changed while loading; restart from the first page',
                { status: 409, details: { restartPage: 1 } }
            );
        }
        if (pagination.cursor) {
            const expectedCursorRank = (pagination.page - 1) * pagination.pageSize;
            if (metadata.cursor_present !== true || Number(metadata.cursor_rank || 0) !== expectedCursorRank) {
                throw new PaymentReadinessError(
                    'unresolved_cursor_invalid',
                    'Unresolved queue cursor does not match the requested page',
                    { status: 422 }
                );
            }
        }
        const candidates = result.rows.filter(row => row.payment_order_id != null);
        const hasMore = candidates.length > pagination.pageSize;
        const rows = candidates.slice(0, pagination.pageSize);
        const nextCursor = hasMore && rows.length
            ? Number(rows[rows.length - 1].payment_order_id)
            : null;
        return {
            fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
            fiscalLocationId: Number(scope.mapping.fiscal_location_id),
            fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
            registerWide: true,
            page: pagination.page,
            pageSize: pagination.pageSize,
            myCount,
            registerCount,
            snapshotRevision: currentSnapshotRevision,
            nextCursor,
            hasMore,
            orders: rows.map(row => ({
                id: Number(row.payment_order_id),
                orderKey: row.order_key,
                isMine: Number(row.created_by_user_id || row.cashier_user_id || 0) === currentUserId,
                cashierIdentity: row.cashier_user_id == null ? null : `user:${Number(row.cashier_user_id)}`,
                paymentStatus: row.payment_status,
                fiscalStatus: publicFiscalQueueStatus(row),
                rawFiscalStatus: row.fiscal_status,
                totalAmountMinor: String(row.total_amount_minor),
                currency: row.currency,
                confirmedAt: row.confirmed_at || null,
                fiscalOperationId: row.fiscal_operation_id == null ? null : Number(row.fiscal_operation_id),
                providerOperationId: row.provider_operation_id || null,
                outboxJobId: row.outbox_job_id == null ? null : Number(row.outbox_job_id),
                outboxStatus: row.outbox_status || null,
                attempts: row.attempts == null ? null : Number(row.attempts),
                maxAttempts: row.max_attempts == null ? null : Number(row.max_attempts),
                lastErrorCode: row.last_error_code || null,
                nextRunAt: row.next_run_at || null,
                incidentReason: row.stuck_reason || row.last_error_code || null
            }))
        };
    });
}

// Names for the history filters, so the cashier picks a shift or a person instead of typing an id.
async function loadSalesReportFilterOptions(client, mapping) {
    const params = [mapping.fiscal_profile_id, mapping.fiscal_register_id];
    const shifts = await client.query(
        `SELECT id, status, COALESCE(provider_opened_at, opened_at, created_at) AS opened_at
           FROM fiscal_shifts
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
          ORDER BY id DESC
          LIMIT 30`,
        params
    );
    const cashiers = await client.query(
        `SELECT users.id AS user_id,
                COALESCE(MAX(binding.cashier_name), users.name, users.username) AS name
           FROM (
                 SELECT DISTINCT cashier_user_id
                   FROM payment_orders
                  WHERE fiscal_profile_id = $1
                    AND fiscal_register_id = $2
                    AND cashier_user_id IS NOT NULL
                ) seller
           JOIN users ON users.id = seller.cashier_user_id
           LEFT JOIN fiscal_cashier_bindings binding
             ON binding.user_id = users.id
            AND binding.fiscal_profile_id = $1
            AND binding.fiscal_register_id = $2
          GROUP BY users.id, users.name, users.username
          ORDER BY name, user_id`,
        params
    );
    return {
        shifts: shifts.rows.map(row => ({
            id: Number(row.id),
            status: row.status || null,
            openedAt: row.opened_at || null
        })),
        cashiers: cashiers.rows.map(row => ({ userId: Number(row.user_id), name: String(row.name || '') }))
    };
}

async function loadCheckboxSalesReport({
    dbPool = pool,
    user,
    crmProfileKey,
    locationAlias,
    registerAlias,
    authorizationCrmProfileKey = null,
    businessContext = null,
    dateFrom = null,
    dateTo = null,
    shiftId = null,
    cashierUserId = null,
    page = 1,
    pageSize = 50
} = {}) {
    const normalizeBoundedInteger = (value, { fallback, maximum, code, label }) => {
        if (value == null || value === '') return fallback;
        const normalized = Number(value);
        if (!Number.isSafeInteger(normalized) || normalized < 1 || normalized > maximum) {
            throw new PaymentReadinessError(code, `${label} is invalid`, { status: 422 });
        }
        return normalized;
    };
    const normalizeDateFilter = (value, { code, label }) => {
        if (value == null || value === '') return null;
        const normalized = String(value).trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
            throw new PaymentReadinessError(code, `${label} is invalid`, { status: 422 });
        }
        const parsed = new Date(`${normalized}T00:00:00.000Z`);
        if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== normalized) {
            throw new PaymentReadinessError(code, `${label} is invalid`, { status: 422 });
        }
        return normalized;
    };
    const normalizedPage = normalizeBoundedInteger(page, {
        fallback: 1,
        maximum: 10000,
        code: 'checkbox_report_page_invalid',
        label: 'Report page'
    });
    const normalizedPageSize = normalizeBoundedInteger(pageSize, {
        fallback: 50,
        maximum: 100,
        code: 'checkbox_report_page_size_invalid',
        label: 'Report page size'
    });
    const offset = (normalizedPage - 1) * normalizedPageSize;
    const normalizedDateFrom = normalizeDateFilter(dateFrom, {
        code: 'checkbox_report_date_from_invalid',
        label: 'Report start date'
    });
    const normalizedDateTo = normalizeDateFilter(dateTo, {
        code: 'checkbox_report_date_to_invalid',
        label: 'Report end date'
    });
    if (normalizedDateFrom && normalizedDateTo && normalizedDateFrom > normalizedDateTo) {
        throw new PaymentReadinessError('checkbox_report_date_range_invalid', 'Report date range is invalid', { status: 422 });
    }
    const normalizedShiftId = shiftId == null || shiftId === ''
        ? null
        : Number(shiftId);
    if (normalizedShiftId != null && (!Number.isSafeInteger(normalizedShiftId) || normalizedShiftId <= 0)) {
        throw new PaymentReadinessError('shift_id_invalid', 'Fiscal shift id is invalid', { status: 422 });
    }
    const cashierFilterIsMine = String(cashierUserId || '').trim().toLowerCase() === 'mine';
    const normalizedCashierUserId = cashierFilterIsMine
        ? Number(user?.id || 0)
        : (cashierUserId == null || cashierUserId === '' ? null : Number(cashierUserId));
    if (normalizedCashierUserId != null && (!Number.isSafeInteger(normalizedCashierUserId) || normalizedCashierUserId <= 0)) {
        throw new PaymentReadinessError('cashier_user_id_invalid', 'Cashier user id filter is invalid', { status: 422 });
    }
    const requestedBusinessContext = String(businessContext || authorizationCrmProfileKey || '').trim();
    const normalizedBusinessContext = requestedBusinessContext
        ? normalizeKnownBusinessContext(requestedBusinessContext)
        : null;
    if (requestedBusinessContext && !normalizedBusinessContext) {
        throw new PaymentReadinessError('fiscal_business_context_unknown', 'Fiscal business context is unknown', { status: 422 });
    }
    return withTransaction(dbPool, async client => {
        const scope = await loadScope(client, {
            user,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action: 'payments.view',
            authorizationCrmProfileKey,
            requireUserAuthorization: true,
            requireFiscalBinding: false
        });
        if (!scope.mapping) {
            throw new PaymentReadinessError('mapping_missing', 'Fiscal profile/register mapping is missing', { status: 409 });
        }
        const params = [
            scope.mapping.fiscal_profile_id,
            scope.mapping.fiscal_register_id,
            normalizedDateFrom,
            normalizedDateTo,
            normalizedShiftId,
            normalizedCashierUserId,
            normalizedBusinessContext,
            scope.mapping.crm_profile_key,
            cashierFilterIsMine
        ];
        const rowsResult = await client.query(
            `WITH latest_job AS (
                 SELECT DISTINCT ON (payment_order_id)
                        payment_order_id,
                        status AS outbox_status,
                        attempts,
                        max_attempts,
                        last_error_code,
                        next_run_at
                   FROM payment_outbox_jobs
                  WHERE fiscal_profile_id = $1
                    AND payment_order_id IS NOT NULL
                    AND job_type IN ('receipt_sell', 'receipt_status_lookup')
                  ORDER BY payment_order_id, created_at DESC, id DESC
             ),
             latest_receipt AS (
                 SELECT DISTINCT ON (payment_order_id)
                        payment_order_id,
                        status AS receipt_status,
                        provider_receipt_id,
                        provider_tax_url,
                        provider_pdf_url,
                        provider_qr_url,
                        fiscalized_at
                   FROM fiscal_receipts
                  WHERE fiscal_profile_id = $1
                    AND payment_order_id IS NOT NULL
                    AND receipt_type = 'sale'
                  ORDER BY payment_order_id, created_at DESC, id DESC
             )
             SELECT
                 po.id,
                 po.order_key,
                 po.payment_status,
                 po.fiscal_status,
                 po.payment_method,
                 po.total_amount_minor,
                 po.currency,
                 po.confirmed_at,
                 job.outbox_status,
                 job.attempts,
                 job.max_attempts,
                 job.last_error_code,
                 job.next_run_at,
                 receipt.provider_receipt_id,
                 receipt.provider_tax_url,
                 receipt.provider_pdf_url,
                 receipt.provider_qr_url,
                 receipt.fiscalized_at
               FROM payment_orders po
               LEFT JOIN latest_job job ON job.payment_order_id = po.id
               LEFT JOIN latest_receipt receipt ON receipt.payment_order_id = po.id
               LEFT JOIN fiscal_operations fo
                 ON fo.payment_order_id = po.id
                AND fo.fiscal_profile_id = po.fiscal_profile_id
                AND fo.operation_type = 'sale'
              WHERE po.fiscal_profile_id = $1
                AND po.fiscal_register_id = $2
                AND po.payment_status = 'confirmed'
                AND ($3::date IS NULL OR (po.confirmed_at AT TIME ZONE 'Europe/Kyiv')::date >= $3::date)
                AND ($4::date IS NULL OR (po.confirmed_at AT TIME ZONE 'Europe/Kyiv')::date <= $4::date)
                AND ($5::bigint IS NULL OR fo.fiscal_shift_id = $5::bigint)
                AND (
                    $6::bigint IS NULL
                    OR ($9::boolean = TRUE AND COALESCE(po.created_by_user_id, po.cashier_user_id) = $6::bigint)
                    OR ($9::boolean = FALSE AND po.cashier_user_id = $6::bigint)
                )
                AND ($7::text IS NULL OR COALESCE(po.business_context, $8::text) = $7::text)
              ORDER BY po.confirmed_at DESC NULLS LAST, po.id DESC
              LIMIT $10 OFFSET $11`,
            [...params, normalizedPageSize, offset]
        );
        const rows = rowsResult.rows.map(row => ({
            id: Number(row.id),
            orderKey: row.order_key,
            paymentStatus: row.payment_status,
            fiscalStatus: publicFiscalQueueStatus(row),
            rawFiscalStatus: row.fiscal_status,
            paymentMethod: row.payment_method,
            totalAmountMinor: String(row.total_amount_minor),
            currency: row.currency,
            confirmedAt: row.confirmed_at || null,
            outboxStatus: row.outbox_status || null,
            attempts: row.attempts == null ? null : Number(row.attempts),
            maxAttempts: row.max_attempts == null ? null : Number(row.max_attempts),
            lastErrorCode: row.last_error_code || null,
            nextRunAt: row.next_run_at || null,
            providerReceiptId: row.provider_receipt_id || null,
            providerTaxUrl: row.provider_tax_url || null,
            providerPdfUrl: row.provider_pdf_url || null,
            providerQrUrl: row.provider_qr_url || null,
            fiscalizedAt: row.fiscalized_at || null
        }));
        const totalsResult = await client.query(
             `WITH latest_job AS (
                 SELECT DISTINCT ON (payment_order_id)
                        payment_order_id,
                        status AS outbox_status,
                        attempts,
                        max_attempts
                   FROM payment_outbox_jobs
                  WHERE fiscal_profile_id = $1
                    AND payment_order_id IS NOT NULL
                    AND job_type IN ('receipt_sell', 'receipt_status_lookup')
                  ORDER BY payment_order_id, created_at DESC, id DESC
             ),
             filtered AS (
                 SELECT po.id,
                        po.fiscal_status,
                        po.payment_method,
                        po.total_amount_minor,
                        job.outbox_status,
                        job.attempts,
                        job.max_attempts
                   FROM payment_orders po
                   LEFT JOIN latest_job job ON job.payment_order_id = po.id
                   LEFT JOIN fiscal_operations fo
                     ON fo.payment_order_id = po.id
                    AND fo.fiscal_profile_id = po.fiscal_profile_id
                    AND fo.operation_type = 'sale'
                  WHERE po.fiscal_profile_id = $1
                    AND po.fiscal_register_id = $2
                    AND po.payment_status = 'confirmed'
                    AND ($3::date IS NULL OR (po.confirmed_at AT TIME ZONE 'Europe/Kyiv')::date >= $3::date)
                    AND ($4::date IS NULL OR (po.confirmed_at AT TIME ZONE 'Europe/Kyiv')::date <= $4::date)
                    AND ($5::bigint IS NULL OR fo.fiscal_shift_id = $5::bigint)
                    AND (
                        $6::bigint IS NULL
                        OR ($9::boolean = TRUE AND COALESCE(po.created_by_user_id, po.cashier_user_id) = $6::bigint)
                        OR ($9::boolean = FALSE AND po.cashier_user_id = $6::bigint)
                    )
                    AND ($7::text IS NULL OR COALESCE(po.business_context, $8::text) = $7::text)
             ),
             status_counts AS (
                 SELECT jsonb_object_agg(public_status, status_count) AS status_counts
                   FROM (
                     SELECT CASE
                               WHEN outbox_status = 'dead' THEN 'dead'
                               WHEN outbox_status = 'failed'
                                 THEN CASE
                                          WHEN max_attempts > 0 AND attempts >= max_attempts THEN 'failed_terminal'
                                          ELSE 'failed_retryable'
                                      END
                               WHEN outbox_status = 'queued' AND fiscal_status = 'failed' THEN 'failed_retryable'
                               WHEN fiscal_status IN ('blocked', 'validation_failed') THEN 'failed_terminal'
                               ELSE fiscal_status
                            END AS public_status,
                            COUNT(*) AS status_count
                       FROM filtered
                      GROUP BY public_status
                   ) grouped
             ),
             totals AS (
                 SELECT
                     COUNT(*) AS total_count,
                     COALESCE(SUM(total_amount_minor), 0)::text AS payment_total_minor,
                     COALESCE(SUM(total_amount_minor) FILTER (WHERE payment_method = 'cash'), 0)::text AS cash_total_minor,
                     COALESCE(SUM(total_amount_minor) FILTER (WHERE payment_method = 'card_terminal'), 0)::text AS card_terminal_total_minor
                   FROM filtered
             )
             SELECT totals.total_count,
                    totals.payment_total_minor,
                    totals.cash_total_minor,
                    totals.card_terminal_total_minor,
                    COALESCE(status_counts.status_counts, '{}'::jsonb) AS status_counts
               FROM totals
               CROSS JOIN status_counts`,
            params
        );
        const totalsRow = totalsResult.rows[0] || {};
        // Refunds count in the period and shift where the money went back, the same
        // way the shift checklist counts them, so both screens show one number.
        const refundsResult = await client.query(
            `SELECT
                 COALESCE(SUM(refund.amount_minor), 0)::text AS refund_total_minor,
                 COALESCE(SUM(refund.amount_minor) FILTER (WHERE refund.refund_method = 'cash'), 0)::text AS cash_refund_minor,
                 COALESCE(SUM(refund.amount_minor) FILTER (WHERE refund.refund_method = 'card_terminal'), 0)::text AS card_terminal_refund_minor
               FROM payment_refunds refund
               JOIN payment_orders po
                 ON po.id = refund.payment_order_id
                AND po.fiscal_profile_id = refund.fiscal_profile_id
              WHERE refund.fiscal_profile_id = $1
                AND refund.fiscal_register_id = $2
                AND refund.money_refund_status IN ('pending', 'refunded', 'unknown')
                AND ($3::date IS NULL OR (COALESCE(refund.approved_at, refund.requested_at) AT TIME ZONE 'Europe/Kyiv')::date >= $3::date)
                AND ($4::date IS NULL OR (COALESCE(refund.approved_at, refund.requested_at) AT TIME ZONE 'Europe/Kyiv')::date <= $4::date)
                AND ($5::bigint IS NULL OR refund.fiscal_shift_id = $5::bigint)
                AND ($6::bigint IS NULL OR refund.requested_by_user_id = $6::bigint)
                AND ($7::text IS NULL OR COALESCE(po.business_context, $8::text) = $7::text)`,
            params.slice(0, 8)
        );
        const refundsRow = refundsResult.rows[0] || {};
        const filterOptions = await loadSalesReportFilterOptions(client, scope.mapping);
        const minor = value => BigInt(value || 0);
        const net = (sold, refunded) => (minor(sold) - minor(refunded)).toString();
        return {
            fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
            fiscalLocationId: Number(scope.mapping.fiscal_location_id),
            fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
            internalReport: true,
            officialZReport: false,
            page: normalizedPage,
            pageSize: normalizedPageSize,
            totalCount: Number(totalsRow.total_count || 0),
            filters: {
                dateFrom: normalizedDateFrom,
                dateTo: normalizedDateTo,
                shiftId: normalizedShiftId,
                cashierUserId: normalizedCashierUserId
            },
            totals: {
                paymentTotalMinor: String(totalsRow.payment_total_minor || '0'),
                cashTotalMinor: String(totalsRow.cash_total_minor || '0'),
                cardTerminalTotalMinor: String(totalsRow.card_terminal_total_minor || '0'),
                refundTotalMinor: String(refundsRow.refund_total_minor || '0'),
                cashRefundMinor: String(refundsRow.cash_refund_minor || '0'),
                cardTerminalRefundMinor: String(refundsRow.card_terminal_refund_minor || '0'),
                netTotalMinor: net(totalsRow.payment_total_minor, refundsRow.refund_total_minor),
                netCashMinor: net(totalsRow.cash_total_minor, refundsRow.cash_refund_minor),
                netCardTerminalMinor: net(totalsRow.card_terminal_total_minor, refundsRow.card_terminal_refund_minor),
                statusCounts: totalsRow.status_counts || {}
            },
            orders: rows,
            filterOptions
        };
    });
}

async function loadOperationalHealth({
    dbPool = pool,
    user,
    crmProfileKey,
    locationAlias,
    registerAlias,
    authorizationCrmProfileKey = null,
    env = process.env
} = {}) {
    return withTransaction(dbPool, async client => {
        const scope = await loadScope(client, {
            user,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action: 'fiscal.audit.view',
            authorizationCrmProfileKey,
            requireUserAuthorization: true,
            requireFiscalBinding: false
        });
        if (!scope.mapping) {
            throw new PaymentReadinessError('mapping_missing', 'Fiscal profile/register mapping is missing', { status: 409 });
        }
        const latest = await loadLatestReadinessSnapshot(client, scope);
        const readiness = serializeReadinessSnapshot(latest);
        const queue = await client.query(
            `SELECT
                 COUNT(*) FILTER (WHERE job.status IN ('queued', 'failed', 'claimed', 'running')) AS queue_depth,
                 MIN(job.created_at) FILTER (WHERE job.status IN ('queued', 'failed', 'claimed', 'running')) AS oldest_pending_at,
                 COUNT(*) FILTER (WHERE fo.status = 'unknown' OR po.fiscal_status = 'unknown') AS unknown_count,
                 COUNT(*) FILTER (WHERE job.status = 'dead') AS dead_count
               FROM payment_outbox_jobs job
               LEFT JOIN fiscal_operations fo
                 ON fo.id = job.fiscal_operation_id
                AND fo.fiscal_profile_id = job.fiscal_profile_id
               LEFT JOIN payment_orders po
                 ON po.id = job.payment_order_id
                AND po.fiscal_profile_id = job.fiscal_profile_id
              WHERE job.fiscal_profile_id = $1
                AND COALESCE(po.fiscal_register_id, fo.fiscal_register_id) = $2`,
            [scope.mapping.fiscal_profile_id, scope.mapping.fiscal_register_id]
        );
        const shift = scope.shift;
        return {
            fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
            fiscalLocationId: Number(scope.mapping.fiscal_location_id),
            fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
            checkboxIntegrationEnabled: isCheckboxIntegrationEnabled(env),
            readinessCode: readiness?.readinessCode || 'readiness_missing',
            staleReadiness: !readiness || readiness.staleReadiness === true,
            queueDepth: Number(queue.rows[0]?.queue_depth || 0),
            oldestPendingAt: queue.rows[0]?.oldest_pending_at || null,
            unknownCount: Number(queue.rows[0]?.unknown_count || 0),
            deadCount: Number(queue.rows[0]?.dead_count || 0),
            shiftOpenDurationSeconds: shift?.opened_at && shift.status === 'open'
                ? Math.floor((Date.now() - new Date(shift.opened_at).getTime()) / 1000)
                : null
        };
    });
}

async function listOperationalIncidents({
    dbPool = pool,
    user,
    crmProfileKey,
    locationAlias,
    registerAlias,
    authorizationCrmProfileKey = null,
    status = 'open'
} = {}) {
    return withTransaction(dbPool, async client => {
        const scope = await loadScope(client, {
            user,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action: 'fiscal.audit.view',
            authorizationCrmProfileKey,
            requireUserAuthorization: true,
            requireFiscalBinding: false
        });
        if (!scope.mapping) {
            throw new PaymentReadinessError('mapping_missing', 'Fiscal profile/register mapping is missing', { status: 409 });
        }
        const normalizedStatus = String(status || 'open').trim().toLowerCase();
        const result = await client.query(
            `SELECT id, fiscal_operation_id, payment_order_id, severity, incident_type,
                    status, details, created_at, resolved_at
               FROM fiscal_operational_incidents
              WHERE fiscal_profile_id = $1
                AND fiscal_register_id = $2
                AND ($3::text = 'all' OR status = $3::text)
              ORDER BY created_at DESC, id DESC
              LIMIT 100`,
            [scope.mapping.fiscal_profile_id, scope.mapping.fiscal_register_id, ['open', 'acknowledged', 'resolved', 'all'].includes(normalizedStatus) ? normalizedStatus : 'open']
        );
        return {
            fiscalProfileId: Number(scope.mapping.fiscal_profile_id),
            fiscalLocationId: Number(scope.mapping.fiscal_location_id),
            fiscalRegisterId: Number(scope.mapping.fiscal_register_id),
            incidents: result.rows.map(row => ({
                id: Number(row.id),
                fiscalOperationId: row.fiscal_operation_id == null ? null : Number(row.fiscal_operation_id),
                paymentOrderId: row.payment_order_id == null ? null : Number(row.payment_order_id),
                severity: row.severity,
                incidentType: row.incident_type,
                status: row.status,
                details: row.details || {},
                createdAt: row.created_at || null,
                resolvedAt: row.resolved_at || null
            }))
        };
    });
}

async function upsertOperationalIncident(client, {
    fiscalProfileId,
    fiscalRegisterId = null,
    fiscalOperationId = null,
    paymentOrderId = null,
    severity = 'warning',
    incidentType,
    idempotencyKey,
    details = {}
} = {}) {
    if (!fiscalProfileId || !incidentType || !idempotencyKey) return null;
    const result = await client.query(
        `INSERT INTO fiscal_operational_incidents (
             fiscal_profile_id, fiscal_register_id, fiscal_operation_id, payment_order_id,
             severity, incident_type, status, idempotency_key, details
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8::jsonb)
         ON CONFLICT (idempotency_key) DO UPDATE
             SET status = CASE
                     WHEN fiscal_operational_incidents.status = 'resolved' THEN 'open'
                     ELSE fiscal_operational_incidents.status
                 END,
                 severity = EXCLUDED.severity,
                 details = fiscal_operational_incidents.details || EXCLUDED.details,
                 recurrence_count = CASE
                     WHEN fiscal_operational_incidents.status = 'resolved'
                     THEN fiscal_operational_incidents.recurrence_count + 1
                     ELSE fiscal_operational_incidents.recurrence_count
                 END,
                 last_seen_at = NOW(),
                 resolved_at = CASE
                     WHEN fiscal_operational_incidents.status = 'resolved' THEN NULL
                     ELSE fiscal_operational_incidents.resolved_at
                 END
         RETURNING id, status`,
        [
            fiscalProfileId,
            fiscalRegisterId,
            fiscalOperationId,
            paymentOrderId,
            severity,
            incidentType,
            idempotencyKey,
            JSON.stringify(details)
        ]
    );
    return result.rows[0] || null;
}

async function resolveOperationalIncidents(client, {
    fiscalProfileId,
    fiscalRegisterId,
    incidentTypes = [],
    reason = 'auto_resolved'
} = {}) {
    const types = (incidentTypes || []).map(type => String(type || '').trim()).filter(Boolean);
    if (!fiscalProfileId || !fiscalRegisterId || !types.length) return 0;
    const result = await client.query(
        `UPDATE fiscal_operational_incidents
            SET status = 'resolved',
                resolved_at = COALESCE(resolved_at, NOW()),
                details = details || jsonb_build_object('auto_resolved_at', to_jsonb(NOW()), 'auto_resolved_reason', $4::text)
          WHERE fiscal_profile_id = $1
            AND fiscal_register_id = $2
            AND incident_type = ANY($3::text[])
            AND status <> 'resolved'`,
        [fiscalProfileId, fiscalRegisterId, types, reason]
    );
    return result.rowCount || 0;
}

async function updateOperationalIncidentStatus({
    dbPool = pool,
    user,
    incidentId,
    status,
    reason = null,
    crmProfileKey,
    locationAlias,
    registerAlias,
    authorizationCrmProfileKey = null
} = {}) {
    const id = Number(incidentId);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new PaymentReadinessError('incident_id_invalid', 'Operational incident id is invalid', { status: 422 });
    }
    const nextStatus = String(status || '').trim().toLowerCase();
    if (!['acknowledged', 'resolved'].includes(nextStatus)) {
        throw new PaymentReadinessError('incident_status_invalid', 'Operational incident status is invalid', { status: 422 });
    }
    const normalizedReason = String(reason || '').trim();
    if (!normalizedReason) {
        throw new PaymentReadinessError('incident_reason_required', 'Incident lifecycle changes require a reason', { status: 422 });
    }
    return withTransaction(dbPool, async client => {
        const scope = await loadScope(client, {
            user,
            crmProfileKey,
            locationAlias,
            registerAlias,
            action: 'fiscal.incident.manage',
            authorizationCrmProfileKey,
            requireUserAuthorization: true,
            requireFiscalBinding: false,
            lockConfiguration: true
        });
        if (!scope.mapping) {
            throw new PaymentReadinessError('mapping_missing', 'Fiscal profile/register mapping is missing', { status: 409 });
        }
        assertIntegrationOwner(scope.mapping, user);
        const result = await client.query(
            `UPDATE fiscal_operational_incidents
                SET status = $4::text,
                    resolved_at = CASE WHEN $4::text = 'resolved' THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
                    details = details || jsonb_build_object(
                        $4::text || '_by_user_id', to_jsonb($5::bigint),
                        $4::text || '_at', to_jsonb(NOW()),
                        $4::text || '_reason', to_jsonb($6::text)
                    )
              WHERE id = $1
                AND fiscal_profile_id = $2
                AND fiscal_register_id = $3
                AND status <> 'resolved'
              RETURNING id, status, resolved_at, details`,
            [
                id,
                scope.mapping.fiscal_profile_id,
                scope.mapping.fiscal_register_id,
                nextStatus,
                user?.id || null,
                normalizedReason.slice(0, 500)
            ]
        );
        if (!result.rows.length) {
            throw new PaymentReadinessError('incident_not_found_or_closed', 'Operational incident is not open in this fiscal scope', { status: 404 });
        }
        await client.query(
            `INSERT INTO fiscal_audit_events (
                 fiscal_profile_id, actor_user_id, event_type, entity_table, entity_id,
                 idempotency_key, after_snapshot, metadata
             )
             VALUES ($1, $2, $3, 'fiscal_operational_incidents', $4, $5, $6::jsonb, $7::jsonb)`,
            [
                scope.mapping.fiscal_profile_id,
                user?.id || null,
                `fiscal_incident_${nextStatus}`,
                id,
                `fiscal_incident_${nextStatus}:${id}:${user?.id || 'unknown'}:${Date.now()}`,
                JSON.stringify({
                    status: result.rows[0].status,
                    resolved_at: result.rows[0].resolved_at || null
                }),
                JSON.stringify({
                    reason: normalizedReason.slice(0, 500),
                    fiscal_register_id: Number(scope.mapping.fiscal_register_id),
                    integration_owner: scope.mapping.register_metadata?.integration_owner || null
                })
            ]
        );
        return {
            incident: {
                id: Number(result.rows[0].id),
                status: result.rows[0].status,
                resolvedAt: result.rows[0].resolved_at || null,
                details: result.rows[0].details || {}
            }
        };
    });
}

async function countCloseBlockers(client, shift) {
    return countFiscalShiftCloseBlockers(client, {
        fiscalProfileId: shift.fiscal_profile_id,
        fiscalRegisterId: shift.fiscal_register_id
    });
}

async function recordPhase1CloseBlocked(client, {
    shift,
    user,
    requestKey,
    blockerCount,
    stage
}) {
    const eventIdempotencyKey = `phase1_shift_close_blocked:${shift.id}:${fingerprint({ requestKey, stage }).slice(0, 32)}`;
    const snapshot = {
        fiscal_shift_id: Number(shift.id),
        fiscal_register_id: Number(shift.fiscal_register_id),
        blocker_count: Number(blockerCount),
        stage
    };
    await client.query(
        `INSERT INTO fiscal_audit_events (
             fiscal_profile_id, actor_user_id, event_type, entity_table, entity_id,
             idempotency_key, after_snapshot, metadata
         )
         SELECT $1::bigint, $2::integer, 'phase1_shift_close_blocked', 'fiscal_shifts',
                $3::bigint, $4::text, $5::jsonb, $6::jsonb
          WHERE NOT EXISTS (
                SELECT 1
                  FROM fiscal_audit_events
                 WHERE event_type = 'phase1_shift_close_blocked'
                   AND idempotency_key = $4::text
          )`,
        [
            shift.fiscal_profile_id,
            user?.id || null,
            shift.id,
            eventIdempotencyKey,
            JSON.stringify(snapshot),
            JSON.stringify({ phase: 'thin_mvp_shift_close', reason: 'unresolved_financial_operations' })
        ]
    );
    await safePublishFiscalEvent(
        client,
        'shift.close_blocked',
        {
            fiscalProfileId: Number(shift.fiscal_profile_id),
            fiscalRegisterId: Number(shift.fiscal_register_id),
            fiscalShiftId: Number(shift.id),
            blockerCount: Number(blockerCount),
            stage,
            phase: 'thin_mvp_shift_close'
        },
        'fiscal_shift',
        String(shift.id),
        eventIdempotencyKey
    );
}

function phase1CloseBlockedError(blockerCount) {
    return new PaymentReadinessError('shift_close_blocked_unresolved', 'Unresolved payment/fiscal operations block shift close', {
        status: 409,
        details: { blockerCount: Number(blockerCount) }
    });
}

async function assertPhase1ClosePaymentDrain(env = process.env, client, shift, user, routeOptionId) {
    if (isCheckboxPaymentAcceptanceEnabled(env)) {
        if (hasShiftStoppedTakingSales(shift)) return;
        const drain = await loadActiveTestDrain(client, shift.fiscal_profile_id, shift.fiscal_register_id);
        if (drain && String(drain.fiscal_shift_id) === String(shift.id)) {
            const scope = await require('./sharedTestDayService').authorizeScope(client, { user, shiftId: shift.id, routeOptionId });
            if (scope.fingerprint === drain.scope_fingerprint && String(drain.initiated_by_user_id) === String(user.id)
                && drain.initiating_route_option_id === routeOptionId) return;
        }
        throw new PaymentReadinessError(
            'phase1_close_requires_payment_drain',
            'Disable new Checkbox payment acceptance before closing the Phase-1 shift',
            { status: 409 }
        );
    }
}

async function loadPhase1CloseFiscalBinding(client, shift) {
    const candidates = await client.query(
        `SELECT binding.id, binding.user_id
           FROM fiscal_operations open_operation
           JOIN fiscal_cashier_bindings binding
             ON binding.fiscal_profile_id = open_operation.fiscal_profile_id
            AND binding.fiscal_register_id = open_operation.fiscal_register_id
             AND binding.fiscal_location_id = open_operation.fiscal_location_id
             AND binding.provider = open_operation.provider
             AND binding.provider_cashier_id IS NOT DISTINCT FROM open_operation.provider_cashier_id
             AND binding.provider_cashier_login_ref = open_operation.cashier_credential_ref
             AND (
                 NULLIF(BTRIM(open_operation.request_snapshot->>'cashier_binding_id'), '') IS NULL
                 OR (
                     open_operation.request_snapshot->>'cashier_binding_id' ~ '^[1-9][0-9]*$'
                     AND binding.id = (open_operation.request_snapshot->>'cashier_binding_id')::bigint
                 )
             )
             AND binding.status = 'active'
          WHERE open_operation.id = $1
            AND open_operation.fiscal_shift_id = $2
            AND open_operation.fiscal_profile_id = $3
            AND open_operation.fiscal_register_id = $4
            AND open_operation.operation_type = 'shift_open'
            AND open_operation.provider = 'checkbox'
            AND NULLIF(BTRIM(open_operation.cashier_credential_ref), '') IS NOT NULL
          LIMIT 2`,
        [shift.open_operation_id, shift.id, shift.fiscal_profile_id, shift.fiscal_register_id]
    );
    if (candidates.rows.length !== 1) {
        throw new PaymentReadinessError(
            'phase1_close_cashier_binding_missing',
            'Exact fiscal cashier binding from the shift-open operation is required for close',
            { status: 409 }
        );
    }
    const candidate = candidates.rows[0];
    const binding = await loadFiscalCashierBinding(client, {
        userId: candidate.user_id,
        fiscalProfileId: shift.fiscal_profile_id,
        fiscalRegisterId: shift.fiscal_register_id,
        bindingId: candidate.id
    });
    assertFiscalCashierBindingCapability(binding, 'fiscal.shift.close');
    return binding;
}

async function loadAndAuthorizePhase1CloseShift(client, {
    user,
    shiftId,
    lock = false,
    requireProviderOpen = true
} = {}) {
    const lockClause = lock ? ' FOR UPDATE' : '';
    const shiftResult = await client.query(
        `SELECT fs.*,
                fp.crm_profile_key,
                fp.legal_entity_key,
                fp.provider_organization_id,
                fr.fiscal_location_id,
                fr.register_alias,
                fr.provider_register_id,
                fr.provider_license_ref,
                fr.provider,
                fr.feature_enabled,
                fr.acceptance_enabled,
                fr.status AS fiscal_register_status,
                fr.metadata AS register_metadata,
                COALESCE(fr.metadata->>'expected_is_test', fr.metadata->>'expectedIsTest') AS register_expected_is_test,
                fl.location_alias,
                fl.provider_outlet_id
           FROM fiscal_shifts fs
           JOIN fiscal_profiles fp
             ON fp.id = fs.fiscal_profile_id
           JOIN fiscal_registers fr
             ON fr.id = fs.fiscal_register_id
            AND fr.fiscal_profile_id = fs.fiscal_profile_id
           JOIN fiscal_locations fl
             ON fl.id = fr.fiscal_location_id
            AND fl.fiscal_profile_id = fr.fiscal_profile_id
          WHERE fs.id = $1${lockClause}`,
        [shiftId]
    );
    if (!shiftResult.rows.length) {
        throw new PaymentReadinessError('shift_not_found', 'Fiscal shift not found', { status: 404 });
    }
    const shift = shiftResult.rows[0];
    assertPhase1CloseIntegrationOwner(shift, user);
    const logicalBusinessContext = normalizeKnownBusinessContext(shift.business_context);
    if (logicalBusinessContext) {
        await authorizeFiscalActorAction(client, {
            user,
            action: 'fiscal.shift.close',
            crmProfileKey: logicalBusinessContext
        });
        const binding = await loadPhase1CloseFiscalBinding(client, shift);
        shift.phase1_cashier_binding_id = Number(binding.id);
        shift.phase1_cashier_user_id = Number(binding.user_id);
        shift.phase1_authorization_crm_profile_key = logicalBusinessContext;
    } else {
        await authorizeFiscalAction(client, {
            user,
            action: 'fiscal.shift.close',
            fiscalProfileId: shift.fiscal_profile_id,
            crmProfileKey: shift.crm_profile_key,
            fiscalLocationId: shift.fiscal_location_id,
            fiscalRegisterId: shift.fiscal_register_id
        });
    }
    if (requireProviderOpen && (shift.status !== 'open' || shift.lifecycle_stage !== 'OPENED' || !shift.provider_shift_id)) {
        throw new PaymentReadinessError('shift_not_provider_open', 'Only a provider OPENED shift can be closed by the Phase-1 flow', { status: 409 });
    }
    return shift;
}

async function lockAndAuthorizePhase1CloseShift(client, options = {}) {
    const scopedShift = await loadAndAuthorizePhase1CloseShift(client, {
        ...options,
        lock: false,
        requireProviderOpen: false
    });
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
        scopedShift.fiscal_profile_id,
        scopedShift.fiscal_register_id
    ]);
    const lockedShift = await loadAndAuthorizePhase1CloseShift(client, {
        ...options,
        lock: true,
        requireProviderOpen: false
    });
    if (Number(lockedShift.fiscal_profile_id) !== Number(scopedShift.fiscal_profile_id)
        || Number(lockedShift.fiscal_register_id) !== Number(scopedShift.fiscal_register_id)) {
        throw new PaymentReadinessError(
            'phase1_shift_scope_changed',
            'Fiscal shift scope changed while acquiring the register lock',
            { status: 409 }
        );
    }
    return lockedShift;
}

function phase1CloseOperationIdempotencyKey(idempotencyKey) {
    const digest = crypto.createHash('sha256').update(String(idempotencyKey || '').trim()).digest('hex');
    return `fiscal_operation:phase1_close:${digest}`;
}

async function loadPhase1CloseReplay(client, {
    operationIdempotencyKey,
    shift
} = {}) {
    const result = await client.query(
        `SELECT fo.*,
                fs.status AS current_shift_status,
                fs.lifecycle_stage AS current_shift_lifecycle_stage,
                job.id AS outbox_job_id,
                job.status AS outbox_job_status,
                job.job_type AS outbox_job_type,
                job.payload AS outbox_job_payload,
                job.job_count AS outbox_job_count
           FROM fiscal_operations fo
           JOIN fiscal_shifts fs
             ON fs.id = fo.fiscal_shift_id
            AND fs.fiscal_profile_id = fo.fiscal_profile_id
            AND fs.fiscal_register_id = fo.fiscal_register_id
           LEFT JOIN LATERAL (
                SELECT payment_outbox_jobs.*,
                       COUNT(*) OVER () AS job_count
                  FROM payment_outbox_jobs
                 WHERE payment_outbox_jobs.fiscal_operation_id = fo.id
                   AND payment_outbox_jobs.fiscal_profile_id = fo.fiscal_profile_id
                 ORDER BY payment_outbox_jobs.id DESC
                 LIMIT 1
           ) job ON TRUE
          WHERE fo.idempotency_key = $1`,
        [operationIdempotencyKey]
    );
    if (!result.rows.length) return null;
    const row = result.rows[0];
    const requestSnapshot = row.request_snapshot && typeof row.request_snapshot === 'object' ? row.request_snapshot : {};
    const payload = row.outbox_job_payload && typeof row.outbox_job_payload === 'object' ? row.outbox_job_payload : {};
    const expectedProviderUuid = String(row.provider_operation_id || '').trim();
    const exactScope = row.operation_type === 'shift_close'
        && requestSnapshot.phase === 'thin_mvp_shift_close'
        && Number(row.fiscal_shift_id) === Number(shift.id)
        && Number(row.fiscal_profile_id) === Number(shift.fiscal_profile_id)
        && Number(row.fiscal_register_id) === Number(shift.fiscal_register_id);
    if (!exactScope) {
        throw new PaymentReadinessError('phase1_close_idempotency_conflict', 'Idempotency-Key is already bound to another Phase-1 close request', { status: 409 });
    }
    const exactJob = Number(row.outbox_job_count) === 1
        && Number(row.outbox_job_id) > 0
        && row.outbox_job_type === 'shift_close'
        && String(payload.provider_request_uuid || '').trim() === expectedProviderUuid;
    if (!expectedProviderUuid || !exactJob) {
        throw new PaymentReadinessError('phase1_close_replay_incomplete', 'Existing Phase-1 close request has an incomplete immutable outbox identity', { status: 409 });
    }
    return {
        replayed: true,
        fiscalShiftId: Number(row.fiscal_shift_id),
        fiscalOperationId: Number(row.id),
        outboxJobId: Number(row.outbox_job_id),
        status: row.current_shift_status,
        providerRequestUuid: expectedProviderUuid
    };
}

/** The drawer count for this close, or null when the request carries none (older page, retry). */
async function evaluatePhase1CashCount(client, { count, shift, user }) {
    if (!count) return null;
    // Loaded lazily: the operations service itself depends on this module.
    const { buildCloseChecklist } = require('./cashierOperationsService');
    const checklist = await buildCloseChecklist(client, shift);
    return resolveCloseCashCount({ count, shift, checklist, user });
}

async function requestPhase1ShiftClose({
    dbPool = pool,
    user,
    shiftId,
    routeOptionId = null,
    idempotencyKey,
    body = {},
    env = process.env,
    fetchImpl
} = {}) {
    const key = String(idempotencyKey || '').trim();
    if (!key) throw new PaymentReadinessError('idempotency_key_required', 'Idempotency-Key is required', { status: 400 });
    const count = parseCloseCashCount(body);
    const numericShiftId = Number(shiftId);
    if (!Number.isSafeInteger(numericShiftId) || numericShiftId <= 0) {
        throw new PaymentReadinessError('shift_id_invalid', 'Fiscal shift id is invalid', { status: 422 });
    }
    const operationIdempotencyKey = phase1CloseOperationIdempotencyKey(key);
    const preflight = await withTransaction(dbPool, async client => {
        const shift = await lockAndAuthorizePhase1CloseShift(client, {
            user,
            shiftId: numericShiftId
        });
        await assertPhase1ClosePaymentDrain(env, client, shift, user, routeOptionId);
        // A stopped close is itself a close blocker, so its retry goes before the blocker check.
        const retry = await requeueStoppedShiftClose(client, { shift, user });
        if (retry) return { shift, replay: retry };
        const replay = await loadPhase1CloseReplay(client, { operationIdempotencyKey, shift });
        if (replay) return { shift, replay };
        if (shift.status !== 'open' || shift.lifecycle_stage !== 'OPENED' || !shift.provider_shift_id) {
            throw new PaymentReadinessError('shift_not_provider_open', 'Only a provider OPENED shift can be closed by the Phase-1 flow', { status: 409 });
        }
        const blockers = await countCloseBlockers(client, shift);
        if (blockers > 0) {
            await recordPhase1CloseBlocked(client, {
                shift,
                user,
                requestKey: key,
                blockerCount: blockers,
                stage: 'preflight'
            });
            return { shift, replay: null, blocked: { blockerCount: blockers } };
        }
        await evaluatePhase1CashCount(client, { count, shift, user });
        return { shift, replay: null };
    });
    if (preflight.replay?.retried) {
        requestPaymentOutboxWakeup({ batchSize: 1, reason: 'shift_close_retry_requested' });
    }
    if (preflight.replay) return preflight.replay;
    if (preflight.blocked) throw phase1CloseBlockedError(preflight.blocked.blockerCount);
    const preauthorizedShift = preflight.shift;
    // A Phase-1 close is a recovery action, not a new payment acceptance.
    // Refresh provider identity/shift state before opening the short DB transaction
    // so a stale cached readiness snapshot cannot strand an already-paid shift.
    const freshProviderReadiness = await probeCheckboxReadiness({
        dbPool,
        user,
        cashierBindingId: preauthorizedShift.phase1_cashier_binding_id || null,
        crmProfileKey: preauthorizedShift.crm_profile_key,
        locationAlias: preauthorizedShift.location_alias,
        registerAlias: preauthorizedShift.register_alias,
        action: 'fiscal.shift.close',
        authorizationCrmProfileKey: preauthorizedShift.phase1_authorization_crm_profile_key || null,
        env,
        fetchImpl,
        force: true
    });
    const result = await withTransaction(dbPool, async client => {
        const shift = await lockAndAuthorizePhase1CloseShift(client, {
            user,
            shiftId: numericShiftId
        });
        await assertPhase1ClosePaymentDrain(env, client, shift, user, routeOptionId);
        const replay = await loadPhase1CloseReplay(client, { operationIdempotencyKey, shift });
        if (replay) return replay;
        if (shift.status !== 'open' || shift.lifecycle_stage !== 'OPENED' || !shift.provider_shift_id) {
            throw new PaymentReadinessError('shift_not_provider_open', 'Only a provider OPENED shift can be closed by the Phase-1 flow', { status: 409 });
        }
        const blockers = await countCloseBlockers(client, shift);
        if (blockers > 0) {
            await recordPhase1CloseBlocked(client, {
                shift,
                user,
                requestKey: key,
                blockerCount: blockers,
                stage: 'authoritative'
            });
            return { blocked: { blockerCount: blockers } };
        }
        const cashCount = await evaluatePhase1CashCount(client, { count, shift, user });
        await assertPaymentReadiness({
            client,
            user,
            cashierUserId: shift.phase1_cashier_user_id || null,
            cashierBindingId: shift.phase1_cashier_binding_id || null,
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalLocationId: shift.fiscal_location_id,
            fiscalRegisterId: shift.fiscal_register_id,
            crmProfileKey: shift.crm_profile_key,
            locationAlias: shift.location_alias,
            registerAlias: shift.register_alias,
            action: 'fiscal.shift.close',
            authorizationCrmProfileKey: shift.phase1_authorization_crm_profile_key || null,
            requirePaymentAcceptance: false,
            freshProviderReadiness,
            env
        });
        const binding = await loadFiscalCashierBinding(client, {
            userId: shift.phase1_cashier_user_id || user?.id,
            fiscalProfileId: shift.fiscal_profile_id,
            fiscalRegisterId: shift.fiscal_register_id,
            bindingId: shift.phase1_cashier_binding_id || null
        });
        const credentialRefs = assertCompleteFiscalCredentialRefs(shift, binding);
        const runtimeConfig = loadCheckboxRuntimeConfig({
            env,
            credentialRef: credentialRefs.cashierCredentialRef,
            licenseRef: credentialRefs.registerCredentialRef,
            expectedIsTest: shift.register_expected_is_test
        });
        const fiscalConfig = buildFiscalConfigurationSnapshot({ mapping: shift, binding, runtimeConfig });
        const providerRequestUuid = crypto.randomUUID();
        const operation = await client.query(
            `INSERT INTO fiscal_operations (
                 fiscal_profile_id, fiscal_register_id, fiscal_shift_id, operation_type, status,
                 approval_required, server_approval_status, idempotency_key, provider, provider_operation_id,
                 currency, request_snapshot, initiated_by_user_id,
                 provider_organization_id, provider_outlet_id, provider_register_id, provider_cashier_id,
                 register_credential_ref, cashier_credential_ref, expected_is_test, fiscal_configuration_hash,
                     fiscal_location_id, external_stage
             )
             VALUES ($1, $2, $3, 'shift_close', 'pending', FALSE, 'not_required', $4, 'checkbox', $5,
                     'UAH', $6::jsonb, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'auth')
             ON CONFLICT (idempotency_key) DO NOTHING
             RETURNING *`,
            [
                shift.fiscal_profile_id,
                shift.fiscal_register_id,
                shift.id,
                operationIdempotencyKey,
                providerRequestUuid,
                JSON.stringify({
                    phase: 'thin_mvp_shift_close',
                    provider_request_uuid: providerRequestUuid,
                    provider_shift_id: shift.provider_shift_id,
                    fiscal_configuration_hash: fiscalConfig.hash,
                    provider_context: fiscalConfig.snapshot,
                    external_stage: 'auth',
                    ...(cashCount ? { cash_count: cashCount } : {})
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
            const replayAfterConflict = await loadPhase1CloseReplay(client, { operationIdempotencyKey, shift });
            if (replayAfterConflict) return replayAfterConflict;
            throw new PaymentReadinessError('phase1_close_idempotency_conflict', 'Idempotency-Key conflict could not be resolved safely', { status: 409 });
        }
        await client.query(
            `UPDATE fiscal_shifts
                SET status = 'closing',
                    lifecycle_stage = 'CLOSING',
                    close_operation_id = $2,
                    closed_by_user_id = $3,
                    provider_snapshot = provider_snapshot || $4::jsonb,
                    updated_at = NOW()
              WHERE id = $1`,
            [
                shift.id,
                closeOperation.id,
                user?.id || null,
                JSON.stringify({
                    phase: 'thin_mvp_shift_close',
                    provider_shift_id: shift.provider_shift_id,
                    ...(cashCount ? { cash_count: cashCount } : {}),
                    ...(cashCount && count.opening != null ? {
                        opening_cash: {
                            amount_minor: cashCount.opening_minor,
                            recorded_by_user_id: cashCount.counted_by_user_id,
                            recorded_at: cashCount.counted_at
                        }
                    } : {})
                })
            ]
        );
        const job = await client.query(
            `INSERT INTO payment_outbox_jobs (
                 fiscal_profile_id, fiscal_operation_id, payment_order_id, job_type,
                 status, idempotency_key, payload, external_stage
             )
             VALUES ($1, $2, NULL, 'shift_close', 'queued', $3, $4::jsonb, 'auth')
             ON CONFLICT (idempotency_key) DO UPDATE
                 SET next_run_at = LEAST(payment_outbox_jobs.next_run_at, NOW()),
                     updated_at = NOW()
             RETURNING *`,
            [
                shift.fiscal_profile_id,
                closeOperation.id,
                `payment_outbox:phase1_shift_close:${closeOperation.id}`,
                JSON.stringify({ provider: 'checkbox', provider_request_uuid: providerRequestUuid, fiscal_shift_id: Number(shift.id), phase: 'thin_mvp_shift_close', external_stage: 'auth' })
            ]
        );
        await client.query(
            `INSERT INTO fiscal_audit_events (
                 fiscal_profile_id, actor_user_id, event_type, entity_table, entity_id,
                 idempotency_key, after_snapshot, metadata
             )
             VALUES ($1, $2, 'phase1_shift_close_requested', 'fiscal_operations', $3, $4, $5::jsonb, $6::jsonb)`,
            [
                shift.fiscal_profile_id,
                user?.id || null,
                closeOperation.id,
                `phase1_shift_close_requested:${closeOperation.id}`,
                JSON.stringify({
                    fiscal_shift_id: Number(shift.id),
                    fiscal_operation_id: Number(closeOperation.id),
                    outbox_job_id: Number(job.rows[0].id),
                    status: 'closing',
                    ...(cashCount ? { cash_count: cashCount } : {})
                }),
                JSON.stringify({
                    fiscal_register_id: Number(shift.fiscal_register_id),
                    provider_request_uuid: providerRequestUuid,
                    provider_shift_id: shift.provider_shift_id,
                    phase: 'thin_mvp_shift_close'
                })
            ]
        );
        return {
            replayed: false,
            fiscalShiftId: Number(shift.id),
            fiscalOperationId: Number(closeOperation.id),
            outboxJobId: Number(job.rows[0].id),
            status: 'closing',
            providerRequestUuid
        };
    });
    if (result.blocked) throw phase1CloseBlockedError(result.blocked.blockerCount);
    if (!result.replayed) {
        requestPaymentOutboxWakeup({ batchSize: 1, reason: 'phase1_shift_close_requested' });
    }
    return result;
}

async function runCheckboxReadinessProbeSchedulerOnce({ dbPool = pool, env = process.env, fetchImpl } = {}) {
    if (!isCheckboxIntegrationEnabled(env)) return { ok: true, skipped: true, reason: 'checkbox_integration_disabled', probed: 0 };
    const client = await dbPool.connect();
    try {
        const result = await client.query(
            `WITH provider_contexts AS (
                 SELECT DISTINCT ON (
                        fcb.fiscal_profile_id,
                        fcb.fiscal_register_id,
                        COALESCE(fcb.provider_cashier_id, ''),
                        COALESCE(fcb.provider_cashier_login_ref, ''),
                        COALESCE(fr.provider_license_ref, '')
                    )
                        fp.crm_profile_key,
                        fl.location_alias,
                        fr.register_alias,
                        fr.provider_license_ref AS scheduler_register_credential_ref,
                        fcb.*
                   FROM fiscal_cashier_bindings fcb
                   JOIN fiscal_profiles fp
                     ON fp.id = fcb.fiscal_profile_id
                    AND fp.status = 'active'
                   JOIN fiscal_registers fr
                     ON fr.id = fcb.fiscal_register_id
                    AND fr.fiscal_profile_id = fcb.fiscal_profile_id
                    AND fr.fiscal_location_id = fcb.fiscal_location_id
                    AND fr.status = 'active'
                    AND fr.feature_enabled = TRUE
                    AND fr.provider = 'checkbox'
                   JOIN fiscal_locations fl
                     ON fl.id = fcb.fiscal_location_id
                    AND fl.fiscal_profile_id = fcb.fiscal_profile_id
                    AND fl.crm_profile_key = fp.crm_profile_key
                    AND fl.status = 'active'
                  WHERE fcb.status = 'active'
                  ORDER BY
                        fcb.fiscal_profile_id,
                        fcb.fiscal_register_id,
                        COALESCE(fcb.provider_cashier_id, ''),
                        COALESCE(fcb.provider_cashier_login_ref, ''),
                        COALESCE(fr.provider_license_ref, ''),
                        fcb.id
             )
             SELECT context.*
               FROM provider_contexts context
               LEFT JOIN LATERAL (
                   SELECT snapshot.checked_at, snapshot.id
                     FROM checkbox_readiness_snapshots snapshot
                    WHERE snapshot.fiscal_profile_id = context.fiscal_profile_id
                      AND snapshot.fiscal_register_id = context.fiscal_register_id
                      AND COALESCE(snapshot.provider_cashier_id, '') = COALESCE(context.provider_cashier_id, '')
                      AND COALESCE(snapshot.register_credential_ref, '') = COALESCE(context.scheduler_register_credential_ref, '')
                      AND COALESCE(snapshot.cashier_credential_ref, '') = COALESCE(context.provider_cashier_login_ref, '')
                    ORDER BY snapshot.checked_at DESC, snapshot.id DESC
                    LIMIT 1
               ) latest_readiness ON TRUE
              ORDER BY
                    latest_readiness.checked_at ASC NULLS FIRST,
                    context.fiscal_profile_id,
                    context.fiscal_register_id,
                    COALESCE(context.provider_cashier_id, ''),
                    COALESCE(context.provider_cashier_login_ref, ''),
                    COALESCE(context.scheduler_register_credential_ref, ''),
                    context.id
              LIMIT 20`
        );
        let probed = 0;
        let failed = 0;
        for (const row of result.rows) {
            try {
                const prepared = await withTransaction(dbPool, async tx => {
                    const scope = await loadScopeForBinding(tx, row);
                    if (!scope) return null;
                    const credentialRefs = assertCompleteFiscalCredentialRefs(scope.mapping, scope.binding);
                    const runtimeConfig = loadCheckboxRuntimeConfig({
                        env,
                        credentialRef: credentialRefs.cashierCredentialRef,
                        licenseRef: credentialRefs.registerCredentialRef,
                        expectedIsTest: scope.mapping.register_expected_is_test
                    });
                    assertRuntimeConfigMatchesMapping(scope.mapping, runtimeConfig);
                    scope.runtimeConfig = runtimeConfig;
                    scope.configHash = buildFiscalConfigurationSnapshot({ mapping: scope.mapping, binding: scope.binding, runtimeConfig }).hash;
                    const local = baseReadiness({
                        checkboxIntegrationEnabled: true,
                        paymentAcceptanceEnabled: true,
                        mapping: scope.mapping,
                        matches: 1,
                        binding: scope.binding,
                        tax: scope.tax,
                        shift: scope.shift,
                        blockingClosedShiftSaleCount: scope.blockingClosedShiftSaleCount,
                        runtimeConfig
                    });
                    return { scope, local };
                });
                if (!prepared) continue;
                let resultState;
                    if (!canProbeProviderReadiness(prepared.local)) {
                        resultState = { state: prepared.local, details: { reason: prepared.local.readinessCode } };
                    } else {
                        resultState = await probeProviderSingleFlight(prepared.scope, { fetchImpl, env });
                    }
                const portalSync = await withTransaction(dbPool, async tx => {
                    const syncResult = await syncPortalClosedShift(
                        tx,
                        prepared.scope,
                        resultState.state.providerShiftStatus,
                        resultState.state.providerShiftId
                    );
                    if ((syncResult?.blockedPreSubmitSales || 0) > 0 || (syncResult?.activePreSubmitSales || 0) > 0) {
                        resultState.state.blockingFiscalIncident = true;
                        resultState.state.integrationReady = false;
                        resultState.state.readinessCode = 'paid_sale_closed_shift_reconciliation_required';
                    }
                    await insertReadinessSnapshot(tx, prepared.scope, resultState.state, resultState.details);
                    if (resultState.state.integrationReady === true) {
                        await resolveOperationalIncidents(tx, {
                            fiscalProfileId: prepared.scope.mapping?.fiscal_profile_id,
                            fiscalRegisterId: prepared.scope.mapping?.fiscal_register_id,
                            incidentTypes: ['checkbox.readiness_probe_failed', 'checkbox.provider_unavailable'],
                            reason: 'scheduler_probe_recovered'
                        });
                    }
                    return syncResult;
                });
                if (portalSync?.recoveryQueued === true) {
                    requestPaymentOutboxWakeup({ batchSize: 1, reason: 'scheduler_provider_closed_shift_recovery' });
                }
                probed += 1;
            } catch (error) {
                failed += 1;
                await withTransaction(dbPool, async tx => {
                    await upsertOperationalIncident(tx, {
                        fiscalProfileId: row.fiscal_profile_id,
                        fiscalRegisterId: row.fiscal_register_id,
                        severity: 'warning',
                        incidentType: 'checkbox.readiness_probe_failed',
                        idempotencyKey: `checkbox.readiness_probe_failed:${row.fiscal_profile_id}:${row.fiscal_register_id}`,
                        details: {
                            code: publicError(error).code,
                            message: publicError(error).message,
                            crm_profile_key: row.crm_profile_key,
                            register_alias: row.register_alias,
                            sanitized: true
                        }
                    });
                });
            }
        }
        if (failed > 0) {
            throw new PaymentReadinessError('checkbox_readiness_probe_degraded', 'Checkbox readiness scheduler completed with failed probes', {
                status: 503,
                details: { probed, failed }
            });
        }
        return { ok: true, probed, failed };
    } finally {
        client.release();
    }
}

async function runCheckboxReadinessProbeScheduler(options = {}) {
    if (READINESS_SCHEDULER_IN_FLIGHT) return READINESS_SCHEDULER_IN_FLIGHT;
    const run = runCheckboxReadinessProbeSchedulerOnce(options);
    READINESS_SCHEDULER_IN_FLIGHT = run;
    try {
        return await run;
    } finally {
        if (READINESS_SCHEDULER_IN_FLIGHT === run) {
            READINESS_SCHEDULER_IN_FLIGHT = null;
        }
    }
}

function readinessErrorResponse(error) {
    if (error instanceof PaymentReadinessError
        || error instanceof TestDrainError
        || error instanceof ShiftCashError
        || error instanceof FiscalAccessError
        || error instanceof CheckboxClientError
        || error?.name === 'FiscalSaleRouteError') {
        const safe = publicError(error);
        return {
            status: safe.status || 400,
            body: {
                success: false,
                error: safe.message,
                code: safe.code,
                details: safe.details == null ? undefined : safe.details
            }
        };
    }
    return {
        status: 500,
        body: {
            success: false,
            error: 'Internal Checkbox readiness error',
            code: 'checkbox_readiness_internal_error'
        }
    };
}

module.exports = {
    loadAndAuthorizePhase1CloseShift,
    loadPhase1CloseFiscalBinding,
    PILOT_CRM_PROFILE_KEY,
    PILOT_LOCATION_ALIAS,
    PILOT_REGISTER_ALIAS,
    PaymentReadinessError,
    assertFreshPaymentReadiness,
    assertPaymentReadiness,
    buildFiscalConfigurationSnapshot,
    describeCheckboxConnection,
    loadOperationalHealth,
    loadCheckboxSalesReport,
    loadReadinessState,
    listOperationalIncidents,
    listUnresolvedPaymentOrders,
    normalizeUnresolvedPagination,
    loadPaymentOrderTaxContext,
    paymentTaxContext,
    probeCheckboxReadiness,
    readinessErrorResponse,
    applyPaymentAcceptanceGate,
    finalizeFreshReadiness,
    canProbeProviderReadiness,
    resolveUnreportedPaymentPermissionPolicy,
    resolveProviderShiftReadiness,
    reconcileCachedShiftReadiness,
    freshShiftContextMatches,
    sanitizePersistedReadinessDetails,
    requestPhase1ShiftClose,
    runCheckboxReadinessProbeScheduler,
    updateOperationalIncidentStatus,
    __readinessProbeTest: Object.freeze({
        loadScope,
        providerReadinessProbeKey,
        probeProviderSingleFlight,
        paymentPermissionSnapshotDetails,
        paymentPermissionBlockedByPolicy
    })
};
