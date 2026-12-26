'use strict';

const { normalizeOperatorAuditBatch } = require('./locationConsoleAuditPilot');

function createLocationConsoleOperatorAuditIngest(pool, { operatorIds, now = Date.now }) {
    return async function ingest({ scopeId, deviceId }, body) {
        const events = normalizeOperatorAuditBatch(body, { deviceId, locationId: scopeId, operatorIds }, now());
        if (!events) return null;
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await client.query(
                `INSERT INTO location_console_operator_audit_events AS stored
                    (scope_id, device_id, event_id, occurred_at, event)
                 SELECT $1, $2, (item->>'id')::uuid, (item->>'timestamp')::timestamptz, item
                 FROM jsonb_array_elements($3::jsonb) AS events(item)
                 ORDER BY item->>'id'
                 ON CONFLICT (scope_id, device_id, event_id) DO UPDATE SET event = EXCLUDED.event
                     WHERE stored.event = EXCLUDED.event
                 RETURNING event_id`,
                [scopeId, deviceId, JSON.stringify(events)],
            );
            if (result.rowCount !== events.length) {
                await client.query('ROLLBACK');
                return { conflict: true };
            }
            await client.query('COMMIT');
            return { acceptedIds: events.map(event => event.id) };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    };
}

module.exports = { createLocationConsoleOperatorAuditIngest };
