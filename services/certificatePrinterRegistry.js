'use strict';

const { createHash, randomBytes } = require('node:crypto');
const { getPrintTarget } = require('./certificatePrintOrders');
const ID = /^[a-zA-Z0-9_-]{1,128}$/;

function registeredTarget(row) {
    return {
        deviceId: row.device_id, locationId: row.location_id,
        publicOrigin: row.public_origin, tokenSha256: row.token_sha256
    };
}

function publicStation(row) {
    return { deviceId: row.device_id, locationId: row.location_id, label: row.label, enabled: row.enabled };
}

async function findDevice(db, deviceId, env = process.env) {
    if (!validLocationId(deviceId)) return null;
    const { rows: [row] } = await db.query(
        'SELECT * FROM certificate_printer_station_registry WHERE device_id = $1', [deviceId]);
    if (row) return row.enabled ? registeredTarget(row) : null;
    const legacy = getPrintTarget(env);
    return legacy?.deviceId === deviceId ? legacy : null;
}

async function legacyIfUnmanaged(db, legacy) {
    if (!legacy) return null;
    const { rows } = await db.query(
        'SELECT 1 FROM certificate_printer_station_registry WHERE device_id = $1 OR location_id = $2 LIMIT 1',
        [legacy.deviceId, legacy.locationId]);
    return rows.length ? null : legacy;
}

async function resolvePrintTarget(db, locationId, env = process.env) {
    if (locationId !== undefined && !validLocationId(locationId)) return null;
    const legacy = getPrintTarget(env);
    const location = locationId ?? legacy?.locationId;
    if (location) {
        const { rows: [row] } = await db.query(
            'SELECT * FROM certificate_printer_station_registry WHERE location_id = $1 AND enabled FOR SHARE', [location]);
        if (row) return registeredTarget(row);
        return legacy?.locationId === location ? legacyIfUnmanaged(db, legacy) : null;
    }
    const { rows } = await db.query(
        'SELECT * FROM certificate_printer_station_registry WHERE enabled ORDER BY location_id LIMIT 2 FOR SHARE');
    return rows.length === 1 ? registeredTarget(rows[0]) : null;
}

async function resolvePrintTargetForOrder(client, locationId, env = process.env) {
    const legacy = getPrintTarget(env);
    if (legacy && (locationId === undefined || locationId === legacy.locationId)) {
        // Keep the legacy binding stable until the caller commits its order.
        await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))',
            ['certificate-printer-legacy:' + legacy.locationId]);
    }
    return resolvePrintTarget(client, locationId, env);
}

async function listStations(db) {
    const { rows } = await db.query(
        'SELECT device_id, location_id, label, enabled FROM certificate_printer_station_registry ORDER BY location_id, device_id');
    return rows.map(publicStation);
}

async function listLocations(db, env = process.env) {
    const rows = await listStations(db);
    const listed = rows.filter(station => station.enabled).map(({ locationId, label }) => ({ locationId, label }));
    const legacy = getPrintTarget(env);
    if (legacy && !rows.some(station => station.locationId === legacy.locationId || station.deviceId === legacy.deviceId)) {
        listed.push({ locationId: legacy.locationId, label: legacy.locationId });
    }
    return listed;
}

function validLocationId(value) {
    return typeof value === 'string' && ID.test(value);
}

function enrollmentOrigin(env) {
    try {
        const origin = new URL(env.CERTIFICATE_PRINTER_PUBLIC_ORIGIN || getPrintTarget(env)?.publicOrigin);
        if (origin.protocol === 'https:' && !origin.username && !origin.password
            && origin.pathname === '/' && !origin.search && !origin.hash) return origin.origin;
    } catch { /* Enrollment has no configured HTTPS origin. */ }
    return null;
}

async function registerStation(client, input, operatorId, env = process.env) {
    const { deviceId, locationId, label } = input || {};
    if (!validLocationId(deviceId) || !validLocationId(locationId)
        || typeof label !== 'string' || !label.trim() || label.length > 100 || /[\x00-\x1f\x7f]/.test(label)) {
        return { error: 'invalid_station' };
    }
    const publicOrigin = enrollmentOrigin(env);
    if (!publicOrigin) return { error: 'missing_origin' };
    const legacy = getPrintTarget(env);
    if (legacy?.deviceId === deviceId && legacy.locationId !== locationId) return { error: 'station_conflict' };
    if (legacy?.locationId === locationId) {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            ['certificate-printer-legacy:' + locationId]);
        if (await hasPendingOrders(client, legacy.deviceId, locationId)) return { error: 'legacy_pending' };
    }
    const token = 'egprint_' + randomBytes(32).toString('base64url');
    const digest = createHash('sha256').update(token, 'ascii').digest('hex');
    const { rows: [row] } = await client.query(
        `INSERT INTO certificate_printer_station_registry
             (device_id, location_id, label, public_origin, token_sha256, registered_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT DO NOTHING RETURNING device_id, location_id, label, enabled`,
        [deviceId, locationId, label.trim(), publicOrigin, digest, operatorId]);
    if (!row) return { error: 'station_conflict' };
    if (legacy?.deviceId === deviceId) {
        await client.query('DELETE FROM certificate_printer_station_status WHERE device_id = $1 AND location_id = $2',
            [deviceId, locationId]);
    }
    return { station: publicStation(row), enrollment: { deviceId, locationId, publicOrigin, token } };
}

async function hasPendingOrders(client, deviceId, locationId) {
    const { rowCount } = await client.query(
        `SELECT 1 FROM certificate_print_orders WHERE device_id = $1 AND location_id = $2
         AND status IN ('queued', 'processing') LIMIT 1`, [deviceId, locationId]);
    return rowCount > 0;
}

async function disableStation(client, deviceId) {
    if (!validLocationId(deviceId)) return 'not_found';
    const { rows: [station] } = await client.query(
        'SELECT location_id FROM certificate_printer_station_registry WHERE device_id = $1 FOR UPDATE', [deviceId]);
    if (!station) return 'not_found';
    if (await hasPendingOrders(client, deviceId, station.location_id)) return 'pending';
    await client.query('UPDATE certificate_printer_station_registry SET enabled = false WHERE device_id = $1', [deviceId]);
    return 'disabled';
}

module.exports = { findDevice, resolvePrintTarget, resolvePrintTargetForOrder, listStations, listLocations,
    validLocationId, registerStation, disableStation };
