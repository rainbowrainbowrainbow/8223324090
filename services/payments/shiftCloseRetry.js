'use strict';

const SHIFT_CLOSE_RETRY_STAGE = 'shift_close_lookup';
// Two exact lookups, one close and the lookups that confirm it.
const SHIFT_CLOSE_RETRY_ATTEMPTS = 8;
const SHIFT_CLOSE_JOB_LEASE_SECONDS = 5 * 60;

// The close job of this exact shift that no worker will ever pick up again:
// it is dead, or its worker died on the last allowed attempt.
const STOPPED_CLOSE_JOB_SQL = `
    shift.status = 'closing'
    AND shift.lifecycle_stage = 'CLOSING'
    AND shift.provider_shift_id IS NOT NULL
    AND shift.close_operation_id = operation.id
    AND operation.fiscal_shift_id = shift.id
    AND operation.fiscal_profile_id = shift.fiscal_profile_id
    AND operation.fiscal_register_id = shift.fiscal_register_id
    AND operation.operation_type = 'shift_close'
    AND operation.status <> 'fiscalized'
    AND NULLIF(operation.request_snapshot->>'provider_shift_id', '') = shift.provider_shift_id
    AND job.fiscal_operation_id = operation.id
    AND job.fiscal_profile_id = operation.fiscal_profile_id
    AND job.job_type = 'shift_close'
    AND (
        job.status = 'dead'
        OR (
            job.status IN ('claimed', 'running')
            AND job.attempts >= job.max_attempts
            AND COALESCE(job.heartbeat_at, job.locked_at) < clock_timestamp() - INTERVAL '${SHIFT_CLOSE_JOB_LEASE_SECONDS} seconds'
        )
    )`;

async function loadStoppedShiftClose(client, shift) {
    if (!shift?.id || shift.status !== 'closing') return null;
    const result = await client.query(
        `SELECT job.id AS outbox_job_id,
                COALESCE(job.last_error_code, operation.last_error_code) AS error_code
           FROM fiscal_shifts shift
           JOIN fiscal_operations operation ON operation.id = shift.close_operation_id
           JOIN payment_outbox_jobs job ON job.fiscal_operation_id = operation.id
          WHERE shift.id = $1
            AND ${STOPPED_CLOSE_JOB_SQL}
          ORDER BY job.id DESC
          LIMIT 1`,
        [shift.id]
    );
    const row = result.rows[0];
    return row ? { outboxJobId: Number(row.outbox_job_id), errorCode: row.error_code || null } : null;
}

/**
 * Give a failed shift close another chance without creating a second close.
 * The same job restarts from the exact shift lookup: a shift Checkbox already
 * closed is finished, and only a shift seen OPENED twice is closed again.
 * The caller holds the authorized shift row lock.
 */
async function requeueStoppedShiftClose(client, { shift, user } = {}) {
    if (!shift?.id || shift.status !== 'closing') return null;
    const requeued = await client.query(
        `UPDATE payment_outbox_jobs job
            SET status = 'queued',
                max_attempts = GREATEST(job.max_attempts, job.attempts + ${SHIFT_CLOSE_RETRY_ATTEMPTS}),
                locked_at = NULL,
                locked_by = NULL,
                lock_token = NULL,
                heartbeat_at = NULL,
                external_stage = $2::text,
                payload = job.payload || jsonb_build_object('external_stage', $2::text),
                next_run_at = NOW(),
                last_error_code = NULL,
                last_error_message = NULL,
                updated_at = NOW()
           FROM fiscal_operations operation,
                fiscal_shifts shift
          WHERE shift.id = $1
            AND ${STOPPED_CLOSE_JOB_SQL}
          RETURNING job.id, job.attempts, operation.id AS fiscal_operation_id,
                    operation.provider_operation_id, operation.last_error_code AS previous_error_code`,
        [shift.id, SHIFT_CLOSE_RETRY_STAGE]
    );
    if (!requeued.rows.length) return null;
    const job = requeued.rows[0];
    await client.query(
        `UPDATE fiscal_operations
            SET status = 'pending',
                external_stage = $3,
                next_status_check_at = NOW(),
                last_error_code = NULL,
                last_error_message = NULL
          WHERE id = $1
            AND fiscal_profile_id = $2
            AND status <> 'fiscalized'`,
        [job.fiscal_operation_id, shift.fiscal_profile_id, SHIFT_CLOSE_RETRY_STAGE]
    );
    await client.query(
        `INSERT INTO fiscal_audit_events (
             fiscal_profile_id, actor_user_id, event_type, entity_table, entity_id,
             idempotency_key, after_snapshot, metadata
         )
         VALUES ($1, $2, 'shift_close_retry_requested', 'fiscal_shifts', $3, $4, $5::jsonb, $6::jsonb)`,
        [
            shift.fiscal_profile_id,
            user?.id || null,
            shift.id,
            `shift_close_retry_requested:${job.id}:${job.attempts}`,
            JSON.stringify({ status: 'closing', external_stage: SHIFT_CLOSE_RETRY_STAGE }),
            JSON.stringify({
                fiscal_operation_id: Number(job.fiscal_operation_id),
                outbox_job_id: Number(job.id),
                previous_error_code: job.previous_error_code || null,
                recovery_policy: 'exact_shift_lookup_before_close'
            })
        ]
    );
    return {
        replayed: true,
        retried: true,
        fiscalShiftId: Number(shift.id),
        fiscalOperationId: Number(job.fiscal_operation_id),
        outboxJobId: Number(job.id),
        status: 'closing',
        providerRequestUuid: job.provider_operation_id
    };
}

module.exports = { loadStoppedShiftClose, requeueStoppedShiftClose };
