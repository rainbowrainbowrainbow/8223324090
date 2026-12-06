'use strict';

const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');

const BATCH_SIZES = Object.freeze([4, 8, 16]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID = /^[a-zA-Z0-9_-]{1,128}$/;

function getPrintTarget(env = process.env) {
    if (!env.EVENT_GENIX_CERTIFICATE_PRINTER) return null;
    try {
        const config = JSON.parse(env.EVENT_GENIX_CERTIFICATE_PRINTER);
        const origin = new URL(config.publicOrigin);
        if (typeof config.deviceId !== 'string' || !ID.test(config.deviceId)
            || typeof config.locationId !== 'string' || !ID.test(config.locationId)
            || typeof config.tokenSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(config.tokenSha256)
            || origin.protocol !== 'https:' || origin.username || origin.password
            || origin.pathname !== '/' || origin.search || origin.hash) return null;
        return { deviceId: config.deviceId, locationId: config.locationId,
            publicOrigin: origin.origin, tokenSha256: config.tokenSha256 };
    } catch {
        return null;
    }
}

function authenticatePrinter(authorization, target) {
    const match = /^Bearer (egprint_[A-Za-z0-9_-]{43})$/.exec(authorization || '');
    if (!match) return false;
    const digest = createHash('sha256').update(match[1], 'ascii').digest();
    return timingSafeEqual(digest, Buffer.from(target.tokenSha256, 'hex'));
}

function present(row) {
    return { id: row.id, status: row.status, locationId: row.location_id };
}

async function reserveOrder(client, target, operatorId, requestId, payload) {
    const id = randomUUID();
    const inserted = await client.query(
        `INSERT INTO certificate_print_orders (id, operator_id, request_id, request_payload, batch_group_id, location_id, device_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (operator_id,request_id) DO NOTHING RETURNING *`,
        [id, operatorId, requestId, payload, `cert_batch_${id}`, target.locationId, target.deviceId]
    );
    if (inserted.rows.length) return { created: true, row: inserted.rows[0] };
    const existing = await client.query(
        `SELECT *, request_payload = $3::jsonb AS same_request FROM certificate_print_orders
         WHERE operator_id = $1 AND request_id = $2`,
        [operatorId, requestId, payload]
    );
    return { created: false, row: existing.rows[0] };
}

const REPRINTABLE_STATUSES = new Set(['submitted', 'failed', 'unknown']);
const EFFECTIVE_STATUS = `CASE
    WHEN status = 'processing' AND claimed_at < now() - interval '5 minutes' THEN 'unknown'
    ELSE status END AS status`;

async function status(db, operatorId, id) {
    const { rows } = await db.query(
        `SELECT id, location_id, device_id, claim_request_id, created_at, claimed_at, finished_at,
            ${EFFECTIVE_STATUS}
         FROM certificate_print_orders WHERE id = $1 AND operator_id = $2`, [id, operatorId]
    );
    const row = rows[0];
    return row ? { ...present(row), deviceId: row.device_id, claimRequestId: row.claim_request_id,
        createdAt: row.created_at, claimedAt: row.claimed_at, finishedAt: row.finished_at } : null;
}

async function waitingBatchSummary(db, target) {
    const { rows: [next] } = await db.query(
        `SELECT request_payload->>'quantity' AS quantity, (count(*) OVER ())::int AS waiting
         FROM certificate_print_orders
         WHERE location_id = $1 AND device_id = $2 AND status = 'queued'
         ORDER BY created_at, id LIMIT 1`,
        [target.locationId, target.deviceId]
    );
    const quantity = Number(next?.quantity);
    return { waiting: next?.waiting ?? 0, nextQrCount: Number.isInteger(quantity) && quantity > 0 ? quantity : null };
}

async function listRecent(db, operatorId) {
    const { rows } = await db.query(
        `SELECT id, location_id, created_at, request_payload->>'eventName' AS event_name,
                request_payload->>'quantity' AS quantity, ${EFFECTIVE_STATUS}, reprint_of_id,
                EXISTS (SELECT 1 FROM certificate_print_orders attempt WHERE attempt.reprint_of_id = orders.id) AS has_reprint
         FROM certificate_print_orders orders WHERE operator_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 20`, [operatorId]);
    return rows.map(row => ({ ...present(row),
        eventName: row.event_name || '', quantity: Number(row.quantity) || null, createdAt: row.created_at,
        reprintOf: row.reprint_of_id, canReprint: !row.has_reprint && REPRINTABLE_STATUSES.has(row.status)
    }));
}

async function queueReprint(client, target, operatorId, orderId) {
    // Lock the prior attempt so its acknowledgement cannot race a reprint.
    const { rows: [source] } = await client.query(
        `SELECT id, request_payload, COALESCE(certificate_batch_group_id, batch_group_id) AS certificate_group,
                ${EFFECTIVE_STATUS}, status AS stored_status
         FROM certificate_print_orders
         WHERE id = $1 AND operator_id = $2 AND location_id = $3 FOR UPDATE`,
        [orderId, operatorId, target.locationId]);
    if (!source) return { error: 'not_found' };
    const { rows: [existing] } = await client.query(
        'SELECT id, location_id, status FROM certificate_print_orders WHERE reprint_of_id = $1', [source.id]);
    if (existing) return { order: present(existing), created: false };
    if (!REPRINTABLE_STATUSES.has(source.status)) return { error: 'in_progress' };

    const { rows: [counts] } = await client.query(
        `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'active'
             AND valid_until >= (now() AT TIME ZONE 'Europe/Kyiv')::date)::int AS printable
         FROM certificates WHERE batch_group_id = $1`, [source.certificate_group]);
    if (counts.total !== Number(source.request_payload.quantity) || counts.total === 0 || counts.printable !== counts.total) {
        return { error: 'certificates_unavailable' };
    }

    if (source.stored_status === 'processing') {
        await client.query("UPDATE certificate_print_orders SET status = 'unknown', finished_at = now() WHERE id = $1", [source.id]);
    }
    const id = randomUUID();
    const { rows: [created] } = await client.query(
        `INSERT INTO certificate_print_orders
             (id, operator_id, request_id, request_payload, batch_group_id, location_id, device_id, reprint_of_id, certificate_batch_group_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, location_id, status`,
        [id, operatorId, randomUUID(), source.request_payload, `cert_batch_${id}`, target.locationId,
            target.deviceId, source.id, source.certificate_group]);
    return { order: present(created), created: true };
}

async function claim(db, target) {
    const { rows } = await db.query(
        `WITH next_job AS (
            SELECT id FROM certificate_print_orders
            WHERE status = 'queued' AND location_id = $1 AND device_id = $2
            ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
         ), claimed AS (
            UPDATE certificate_print_orders j SET status = 'processing', claimed_at = now()
            FROM next_job WHERE j.id = next_job.id RETURNING j.id, COALESCE(j.certificate_batch_group_id, j.batch_group_id) AS batch_group_id
         )
         SELECT claimed.id, certificate.cert_code AS "certCode", certificate.valid_until::text AS "validUntil",
             certificate.status AS status
         FROM claimed LEFT JOIN certificates certificate ON certificate.batch_group_id = claimed.batch_group_id
         ORDER BY certificate.id`,
        [target.locationId, target.deviceId]
    );
    return claimedJob(rows);
}

function claimedJob(rows) {
    return rows.length ? {
        id: rows[0].id,
        certificates: rows.filter(row => row.certCode).map(({ certCode, validUntil, status }) => ({ certCode, validUntil, status }))
    } : null;
}

async function claimRecoverable(pool, target, claimId) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Serialize retries of this claim across CRM instances before reading its binding.
        const lock = JSON.stringify(['certificate-print-claim', target.deviceId, target.locationId, claimId]);
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lock]);
        const scope = [target.locationId, target.deviceId, claimId];
        const existing = await client.query(
            `SELECT id, status FROM certificate_print_orders
             WHERE location_id = $1 AND device_id = $2 AND claim_request_id = $3`, scope);
        let selected = existing.rows[0];
        if (!selected) {
            const result = await client.query(
                `WITH next_job AS (
                    SELECT id FROM certificate_print_orders
                    WHERE status = 'queued' AND location_id = $1 AND device_id = $2
                    ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
                 )
                 UPDATE certificate_print_orders job
                 SET status = 'processing', claimed_at = now(), claim_request_id = $3
                 FROM next_job WHERE job.id = next_job.id RETURNING job.id, job.status`, scope);
            selected = result.rows[0];
        }
        let job = null;
        if (selected?.status === 'processing') {
            const { rows } = await client.query(
                `SELECT job.id, certificate.cert_code AS "certCode",
                        certificate.valid_until::text AS "validUntil", certificate.status
                 FROM certificate_print_orders job
                 LEFT JOIN certificates certificate ON certificate.batch_group_id = COALESCE(job.certificate_batch_group_id, job.batch_group_id)
                 WHERE job.id = $1 ORDER BY certificate.id`, [selected.id]);
            job = claimedJob(rows);
        }
        await client.query('COMMIT');
        return job;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function finish(db, target, id, outcome) {
    const { rows } = await db.query(
        `UPDATE certificate_print_orders SET status = $4, finished_at = COALESCE(finished_at,now())
         WHERE id = $1 AND location_id = $2 AND device_id = $3 AND status IN ('processing',$4)
         RETURNING id`,
        [id, target.locationId, target.deviceId, outcome]
    );
    return rows.length > 0;
}

module.exports = { BATCH_SIZES, UUID, getPrintTarget, authenticatePrinter, present, reserveOrder, status, waitingBatchSummary, listRecent, queueReprint, claim, claimRecoverable, finish };
