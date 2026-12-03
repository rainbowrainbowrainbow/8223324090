'use strict';

const PRINTER_REASONS = new Set([
    'PrinterNotSelected', 'PrinterQueueUnavailable', 'PrinterPaused', 'PrinterPaperOut', 'PrinterJam',
    'PrinterDoorOpen', 'PrinterError', 'PrinterOffline', 'PrinterWorkOffline', 'PrinterFormatUnsupported', 'Failed'
]);

function normalizeHeartbeat(body) {
    const { state, reason, queueName, appVersion, buildId } = body || {};
    if (!['ready', 'paused', 'blocked'].includes(state)
        || (state === 'blocked' ? !PRINTER_REASONS.has(reason) : reason != null)
        || (queueName == null ? state === 'ready' : typeof queueName !== 'string'
            || queueName.trim().length === 0 || queueName.length > 120 || /[\x00-\x1f\x7f]/.test(queueName))
        || typeof appVersion !== 'string' || !/^[a-zA-Z0-9.+-]{1,50}$/.test(appVersion)
        || typeof buildId !== 'string' || !/^[a-f0-9]{8}$/.test(buildId)) return null;
    return { state, reason: reason ?? null, queueName: queueName?.trim() ?? null, appVersion, buildId };
}

async function recordHeartbeat(db, target, report) {
    await db.query(
        `INSERT INTO certificate_printer_station_status
             (location_id, device_id, state, reason, queue_name, app_version, build_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (location_id, device_id) DO UPDATE SET
             last_seen_at = now(), state = EXCLUDED.state, reason = EXCLUDED.reason,
             queue_name = EXCLUDED.queue_name, app_version = EXCLUDED.app_version, build_id = EXCLUDED.build_id`,
        [target.locationId, target.deviceId, report.state, report.reason, report.queueName, report.appVersion, report.buildId]);
}

async function readStation(db, target) {
    if (!target) return null;
    const { rows: [row] } = await db.query(
        `SELECT last_seen_at, queue_name, app_version, build_id,
                CASE WHEN last_seen_at < now() - interval '90 seconds' THEN 'offline' ELSE state END AS state,
                CASE WHEN last_seen_at >= now() - interval '90 seconds' THEN reason END AS reason
         FROM certificate_printer_station_status WHERE location_id = $1 AND device_id = $2`,
        [target.locationId, target.deviceId]);
    return {
        locationId: target.locationId, deviceId: target.deviceId, state: row?.state || 'unseen',
        lastSeenAt: row?.last_seen_at ?? null, reason: row?.reason ?? null, queueName: row?.queue_name ?? null,
        appVersion: row?.app_version ?? null, buildId: row?.build_id ?? null
    };
}

module.exports = { normalizeHeartbeat, recordHeartbeat, readStation };
