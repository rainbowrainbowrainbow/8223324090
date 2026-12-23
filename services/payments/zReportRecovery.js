'use strict';

const { pool } = require('../../db');
const { isCheckboxIntegrationEnabled, loadCheckboxRuntimeConfig } = require('../checkbox/config');
const { createProviderFromConfig } = require('../checkbox/provider');
const { createLogger } = require('../../utils/logger');

const log = createLogger('ZReportRecovery');

const Z_REPORT_SEARCH_BATCH = 2;
const Z_REPORT_RETRY_MINUTES = 10;
// The report exists from the moment the shift is closed; after a day a search will not find more.
const Z_REPORT_SEARCH_LIMIT_HOURS = 24;

function createZReportProvider(row, env) {
    return createProviderFromConfig(loadCheckboxRuntimeConfig({
        env,
        credentialRef: row.cashier_credential_ref,
        licenseRef: row.register_credential_ref,
        expectedIsTest: row.expected_is_test
    }));
}

// The claim moves the next attempt forward first, so parallel workers never ask twice.
async function claimShiftsWithoutZReport(dbPool, limit) {
    const result = await dbPool.query(
        `WITH due AS (
             SELECT shift.id
               FROM fiscal_shifts shift
               JOIN fiscal_registers register
                 ON register.id = shift.fiscal_register_id
                AND register.fiscal_profile_id = shift.fiscal_profile_id
              WHERE shift.provider = 'checkbox'
                AND register.status = 'active'
                AND register.feature_enabled = TRUE
                AND shift.status = 'closed'
                AND shift.lifecycle_stage = 'CLOSED'
                AND shift.provider_shift_id IS NOT NULL
                AND shift.close_operation_id IS NOT NULL
                AND shift.closed_at > NOW() - ($2::int * INTERVAL '1 hour')
                AND shift.provider_snapshot ? 'close_result'
                AND COALESCE(shift.provider_snapshot #>> '{close_result,zReport,id}', '') = ''
                AND COALESCE((shift.provider_snapshot #>> '{z_report_search,next_at}')::timestamptz, '-infinity') <= NOW()
              ORDER BY shift.closed_at, shift.id
              LIMIT $1
              FOR UPDATE OF shift SKIP LOCKED
         )
         UPDATE fiscal_shifts shift
            SET provider_snapshot = shift.provider_snapshot || jsonb_build_object(
                    'z_report_search',
                    jsonb_build_object('next_at', NOW() + ($3::int * INTERVAL '1 minute'))
                )
           FROM due, fiscal_operations operation
          WHERE shift.id = due.id
            AND operation.id = shift.close_operation_id
            AND operation.fiscal_profile_id = shift.fiscal_profile_id
            AND operation.operation_type = 'shift_close'
          RETURNING shift.id, shift.provider_shift_id, shift.fiscal_profile_id,
                    operation.id AS close_operation_id, operation.provider_operation_id,
                    operation.provider_register_id, operation.provider_cashier_id,
                    operation.provider_organization_id, operation.cashier_credential_ref,
                    operation.register_credential_ref, operation.expected_is_test`,
        [limit, Z_REPORT_SEARCH_LIMIT_HOURS, Z_REPORT_RETRY_MINUTES]
    );
    return result.rows;
}

async function findZReport(provider, row) {
    const search = await provider.searchReports({
        providerOperationId: row.provider_operation_id || String(row.close_operation_id),
        providerShiftId: row.provider_shift_id,
        providerRegisterId: row.provider_register_id,
        providerCashierId: row.provider_cashier_id,
        providerOrganizationId: row.provider_organization_id,
        expectedIsZReport: true,
        query: { 'shift_id[]': [row.provider_shift_id], is_z_report: true, desc: true, limit: 5 }
    });
    const reports = (search.reports || []).filter(report => report.id
        && report.isZReport === true
        && report.shiftId === row.provider_shift_id);
    // One shift has one Z-report; anything else is not safe to guess.
    return reports.length === 1 ? reports[0] : null;
}

/**
 * Finds the official Z-report of a shift that Checkbox closed without returning one.
 * It only searches: this path never closes a shift and never creates a report.
 */
async function reconcileMissingZReports({
    dbPool = pool,
    env = process.env,
    limit = Z_REPORT_SEARCH_BATCH
} = {}) {
    const summary = { checked: 0, found: 0, failed: 0 };
    if (!isCheckboxIntegrationEnabled(env)) return summary;
    for (const row of await claimShiftsWithoutZReport(dbPool, limit)) {
        summary.checked += 1;
        try {
            const report = await findZReport(createZReportProvider(row, env), row);
            if (!report) continue;
            const { id, shiftId, fiscalCode, serial, isZReport, createdAt, fiscalDate } = report;
            await dbPool.query(
                `UPDATE fiscal_shifts
                    SET provider_snapshot = jsonb_set(provider_snapshot, '{close_result,zReport}', $3::jsonb, TRUE),
                        updated_at = NOW()
                  WHERE id = $1
                    AND provider_shift_id = $2
                    AND COALESCE(provider_snapshot #>> '{close_result,zReport,id}', '') = ''`,
                [row.id, row.provider_shift_id, JSON.stringify({ id, shiftId, fiscalCode, serial, isZReport, createdAt, fiscalDate })]
            );
            summary.found += 1;
        } catch (error) {
            // The claim already scheduled the next attempt.
            summary.failed += 1;
            log.warn('Z-report search failed', { fiscalShiftId: Number(row.id), code: error?.code || 'z_report_search_failed' });
        }
    }
    return summary;
}

module.exports = { reconcileMissingZReports };
