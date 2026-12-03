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

async function status(db, operatorId, id) {
    const { rows } = await db.query(
        `SELECT id, location_id,
            CASE WHEN status = 'processing' AND claimed_at < now() - interval '5 minutes' THEN 'unknown'
                ELSE status END AS status
         FROM certificate_print_orders WHERE id = $1 AND operator_id = $2`, [id, operatorId]
    );
    return rows[0] ? present(rows[0]) : null;
}

async function claim(db, target) {
    const { rows } = await db.query(
        `WITH next_job AS (
            SELECT id FROM certificate_print_orders
            WHERE status = 'queued' AND location_id = $1 AND device_id = $2
            ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
         ), claimed AS (
            UPDATE certificate_print_orders j SET status = 'processing', claimed_at = now()
            FROM next_job WHERE j.id = next_job.id RETURNING j.id, j.batch_group_id
         )
         SELECT claimed.id, certificate.cert_code AS "certCode", certificate.valid_until::text AS "validUntil",
             certificate.status AS status
         FROM claimed LEFT JOIN certificates certificate ON certificate.batch_group_id = claimed.batch_group_id
         ORDER BY certificate.id`,
        [target.locationId, target.deviceId]
    );
    return rows.length ? {
        id: rows[0].id,
        certificates: rows.filter(row => row.certCode).map(({ certCode, validUntil, status }) => ({ certCode, validUntil, status }))
    } : null;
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

module.exports = { BATCH_SIZES, UUID, getPrintTarget, authenticatePrinter, present, reserveOrder, status, claim, finish };
