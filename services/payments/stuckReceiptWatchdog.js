'use strict';

const { pool } = require('../../db');

const STUCK_RECEIPT_INCIDENT_TYPE = 'fiscal.receipt_stuck';
const DEFAULT_GRACE_MINUTES = 5;
const DEFAULT_LOCK_EXPIRY_MS = 5 * 60 * 1000;
// `blocked` receipts and dead jobs already carry their own incident and error code.
const AWAITING_FISCAL_STATUSES = Object.freeze([
    'pending', 'validating', 'ready_to_send', 'sending', 'unknown', 'failed'
]);
const POST_SUBMIT_STAGES = Object.freeze(['sale_submit', 'receipt_lookup', 'complete']);

// Mirrors the claim conditions of the outbox worker: a paid sale that none of them lets
// through has no error code of its own, so nobody would learn that its receipt is missing.
const STUCK_RECEIPT_SQL = `
    WITH waiting AS MATERIALIZED (
        SELECT payment.id AS payment_order_id,
               payment.fiscal_profile_id,
               payment.fiscal_register_id,
               operation.id AS fiscal_operation_id,
               job.id AS job_id,
               (job.status IN ('claimed', 'running')
                   AND COALESCE(job.heartbeat_at, job.locked_at) >= clock_timestamp() - ($3::int * INTERVAL '1 second')
               ) AS in_progress,
               CASE
                   WHEN job.status = 'dead' THEN NULL
                   WHEN job.status IN ('claimed', 'running')
                        AND COALESCE(job.heartbeat_at, job.locked_at) >= clock_timestamp() - ($3::int * INTERVAL '1 second')
                       THEN NULL
                   WHEN payment.confirmed_at >= NOW() - ($2::int * INTERVAL '1 minute') THEN NULL
                   WHEN job.id IS NULL OR job.status = 'succeeded' THEN 'receipt_stuck_job_missing'
                   WHEN register.status <> 'active' OR register.feature_enabled IS NOT TRUE
                       THEN 'receipt_stuck_register_disabled'
                   WHEN cashier.id IS NULL THEN 'receipt_stuck_cashier_disabled'
                   WHEN operation.register_credential_ref IS DISTINCT FROM register.provider_license_ref
                        OR operation.cashier_credential_ref IS DISTINCT FROM cashier.provider_cashier_login_ref
                       THEN 'receipt_stuck_connection_changed'
                   WHEN job.attempts >= job.max_attempts THEN 'receipt_stuck_attempts_exhausted'
                   WHEN job.job_type = 'receipt_sell'
                        AND NOT COALESCE(shift.status = 'open' AND shift.lifecycle_stage = 'OPENED'
                                         AND shift.provider_shift_id IS NOT NULL, FALSE)
                        AND NOT COALESCE(shift.provider_shift_id IS NOT NULL AND (
                                job.external_stage = ANY($4::text[])
                                OR job.payload->>'external_stage' = ANY($4::text[])
                                OR operation.external_stage = ANY($4::text[])
                                OR operation.request_snapshot->>'external_stage' = ANY($4::text[])
                            ), FALSE)
                       THEN 'receipt_stuck_shift_not_open'
                   WHEN job.last_error_code ~ '^checkbox_(runtime_env|credential_ref|integration_disabled)'
                       THEN 'receipt_stuck_connection_unavailable'
                   WHEN job.next_run_at < NOW() - ($2::int * INTERVAL '1 minute')
                       THEN 'receipt_stuck_not_picked_up'
                   ELSE NULL
               END AS reason
          FROM payment_orders payment
          JOIN fiscal_registers register
            ON register.id = payment.fiscal_register_id
           AND register.fiscal_profile_id = payment.fiscal_profile_id
           AND register.provider = 'checkbox'
          LEFT JOIN fiscal_operations operation
            ON operation.payment_order_id = payment.id
           AND operation.fiscal_profile_id = payment.fiscal_profile_id
           AND operation.operation_type = 'sale'
          LEFT JOIN fiscal_shifts shift
            ON shift.id = operation.fiscal_shift_id
           AND shift.fiscal_profile_id = operation.fiscal_profile_id
          LEFT JOIN LATERAL (
               SELECT binding.id, binding.provider_cashier_login_ref
                 FROM fiscal_cashier_bindings binding
                WHERE binding.fiscal_profile_id = payment.fiscal_profile_id
                  AND binding.fiscal_register_id = payment.fiscal_register_id
                  AND binding.user_id = COALESCE(payment.cashier_user_id, operation.initiated_by_user_id)
                  AND (payment.selected_fiscal_cashier_binding_id IS NULL
                       OR binding.id = payment.selected_fiscal_cashier_binding_id)
                  AND binding.status = 'active'
                  AND NULLIF(BTRIM(binding.provider_cashier_login_ref), '') IS NOT NULL
                ORDER BY (binding.provider_cashier_login_ref = operation.cashier_credential_ref) DESC NULLS LAST,
                         binding.id DESC
                LIMIT 1
          ) cashier ON TRUE
          LEFT JOIN LATERAL (
               SELECT candidate.*
                 FROM payment_outbox_jobs candidate
                WHERE candidate.payment_order_id = payment.id
                  AND candidate.fiscal_profile_id = payment.fiscal_profile_id
                  AND candidate.job_type IN ('receipt_sell', 'receipt_status_lookup')
                ORDER BY candidate.created_at DESC, candidate.id DESC
                LIMIT 1
          ) job ON TRUE
         WHERE payment.payment_status = 'confirmed'
           AND payment.fiscal_status = ANY($1::text[])
    ), resolved AS (
        UPDATE fiscal_operational_incidents incident
           SET status = 'resolved',
               resolved_at = NOW(),
               details = incident.details || jsonb_build_object(
                   'auto_resolved_at', NOW(),
                   'auto_resolved_reason', 'receipt_no_longer_stuck'
               )
         WHERE incident.incident_type = $5
           AND incident.status <> 'resolved'
           AND NOT EXISTS (
               SELECT 1 FROM waiting
                WHERE waiting.payment_order_id = incident.payment_order_id
                  AND (waiting.reason IS NOT NULL OR waiting.in_progress)
           )
        RETURNING incident.id
    ), reported AS (
        INSERT INTO fiscal_operational_incidents (
            fiscal_profile_id, fiscal_register_id, fiscal_operation_id, payment_order_id,
            severity, incident_type, status, idempotency_key, details
        )
        SELECT fiscal_profile_id, fiscal_register_id, fiscal_operation_id, payment_order_id,
               'critical', $5, 'open', $5 || ':' || payment_order_id::text,
               jsonb_build_object('error_code', reason, 'job_id', job_id, 'sanitized', TRUE)
          FROM waiting
         WHERE reason IS NOT NULL
        ON CONFLICT (idempotency_key) DO UPDATE
            SET status = CASE
                    WHEN fiscal_operational_incidents.status = 'resolved' THEN 'open'
                    ELSE fiscal_operational_incidents.status
                END,
                recurrence_count = CASE
                    WHEN fiscal_operational_incidents.status = 'resolved'
                    THEN fiscal_operational_incidents.recurrence_count + 1
                    ELSE fiscal_operational_incidents.recurrence_count
                END,
                resolved_at = NULL,
                last_seen_at = NOW(),
                details = fiscal_operational_incidents.details || EXCLUDED.details
        RETURNING id
    )
    SELECT (SELECT COUNT(*)::int FROM reported) AS stuck,
           (SELECT COUNT(*)::int FROM resolved) AS resolved`;

/**
 * Reports paid sales whose receipt cannot move on its own, and closes the report once it can.
 * It only writes incidents: receipts, jobs and payments stay untouched.
 */
async function reportStuckReceipts({
    dbPool = pool,
    graceMinutes = DEFAULT_GRACE_MINUTES,
    lockExpiryMs = DEFAULT_LOCK_EXPIRY_MS
} = {}) {
    const result = await dbPool.query(STUCK_RECEIPT_SQL, [
        AWAITING_FISCAL_STATUSES,
        graceMinutes,
        Math.max(30, Math.floor(lockExpiryMs / 1000)),
        POST_SUBMIT_STAGES,
        STUCK_RECEIPT_INCIDENT_TYPE
    ]);
    const row = result.rows[0] || {};
    return { stuck: Number(row.stuck || 0), resolved: Number(row.resolved || 0) };
}

module.exports = { STUCK_RECEIPT_INCIDENT_TYPE, reportStuckReceipts };
