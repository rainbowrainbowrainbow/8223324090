'use strict';

const AREAS = new Set(['Operator', 'AudioRoute', 'Printer', 'Telegram', 'Announcement', 'Profile', 'MusicPlayback']);
const RESULTS = new Set(['SignedIn', 'SignedOut', 'Rejected', 'Cancelled', 'Expired', 'Disconnected', 'Reconnected',
    'Requested', 'Confirmed', 'Unknown', 'Ready', 'Offline', 'Submitted', 'Played', 'Failed', 'Restored',
    'Playing', 'Started', 'Stopped']);
const PRINTER_RESULTS = new Set(['PrinterNotSelected', 'PrinterQueueUnavailable', 'PrinterPaused', 'PrinterPaperOut',
    'PrinterJam', 'PrinterDoorOpen', 'PrinterError', 'PrinterOffline', 'PrinterWorkOffline', 'PrinterFormatUnsupported']);
const MUSIC_REASONS = new Set(['LibraryScan', 'TrackRead', 'TrackOpen', 'TrackDecode', 'TrackStalled', 'AudioOutput', 'FailureHistory']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_ID = /^(?!0{32}$)[0-9a-f]{32}$/i;
const VERSION = /^\d{1,5}(\.\d{1,5}){1,3}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;

function normalizeDiagnosticEvent(item) {
    const occurredAt = typeof item?.occurredAt === 'string' ? Date.parse(item.occurredAt) : NaN;
    if (typeof item?.id !== 'string' || !UUID.test(item.id)
        || !Number.isFinite(occurredAt) || !AREAS.has(item.area)
        || !(RESULTS.has(item.result) || (item.area === 'Printer' && PRINTER_RESULTS.has(item.result)))) return null;
    const row = {
        event_id: item.id,
        occurred_at: new Date(occurredAt).toISOString(),
        area: item.area,
        outcome: item.result,
        request_id: typeof item.requestId === 'string' && REQUEST_ID.test(item.requestId)
            ? item.requestId.toLowerCase() : null,
    };
    if (item.area === 'MusicPlayback' && item.result === 'Failed' && MUSIC_REASONS.has(item.musicReason)) {
        row.music_reason = item.musicReason;
    }
    return row;
}

function exportLocationConsoleRequest(stored, lookup) {
    if (!Array.isArray(stored)) throw new Error('Invalid pilot diagnostic journal.');
    if (typeof lookup !== 'string' || (!REQUEST_ID.test(lookup) && !/^[0-9a-f]{8}$/i.test(lookup))) {
        throw new Error('Provide the full request ID or the last eight characters shown in the Windows journal.');
    }
    const suffix = lookup.toLowerCase();
    const entries = new Map();
    for (const row of stored) {
        if (typeof row?.request_id !== 'string' || !REQUEST_ID.test(row.request_id)
            || !row.request_id.toLowerCase().endsWith(suffix)) continue;
        if (typeof row.scope_id !== 'string' || !ID.test(row.scope_id)
            || typeof row.device_id !== 'string' || !ID.test(row.device_id)
            || typeof row.app_version !== 'string' || !VERSION.test(row.app_version)) continue;
        const event = normalizeDiagnosticEvent({
            id: row.event_id, occurredAt: row.occurred_at, area: row.area,
            result: row.outcome, requestId: row.request_id, musicReason: row.music_reason,
        });
        const receivedAt = typeof row.received_at === 'string' ? Date.parse(row.received_at) : NaN;
        if (!event || !Number.isFinite(receivedAt)) continue;
        const id = JSON.stringify([row.scope_id, event.request_id]);
        if (!entries.has(id)) entries.set(id, { scopeId: row.scope_id, requestId: event.request_id, events: [] });
        entries.get(id).events.push({
            ...event, device_id: row.device_id, app_version: row.app_version,
            received_at: new Date(receivedAt).toISOString(),
        });
    }
    if (!entries.size) throw new Error('No retained events found for this request.');
    if (entries.size > 1) throw new Error('This lookup matches multiple requests. Use the full ID and the journal for one location.');
    const [report] = entries.values();
    report.events.sort((a, b) => a.received_at.localeCompare(b.received_at));
    return { schemaVersion: 1, ...report };
}

function createLocationConsoleDiagnosticCollector(saveBatch) {
    return async function ingest({ scopeId, deviceId }, payload) {
        const { version, events } = payload ?? {};
        if (typeof version !== 'string' || !VERSION.test(version)
            || !Array.isArray(events) || events.length < 1 || events.length > 32) return null;
        const rows = [];
        for (const item of events) {
            const row = normalizeDiagnosticEvent(item);
            if (!row) return null;
            rows.push(row);
        }
        const persisted = await saveBatch({ scopeId, deviceId, version, rows });
        const storedReasons = new Map((persisted ?? []).map(row => [row.event_id.toLowerCase(), row.music_reason]));
        const acceptedMusicReasonIds = rows.filter(row => row.music_reason && storedReasons.get(row.event_id.toLowerCase()) === row.music_reason)
            .map(row => row.event_id);
        return { acceptedIds: rows.map(row => row.event_id), ...(acceptedMusicReasonIds.length ? { acceptedMusicReasonIds } : {}) };
    };
}

function createLocationConsoleDiagnosticIngest(pool) {
    return createLocationConsoleDiagnosticCollector(async ({ scopeId, deviceId, version, rows }) => {
        const stored = await pool.query(
            'INSERT INTO location_console_diagnostic_events'
            + ' (scope_id, device_id, event_id, occurred_at, area, outcome, app_version, request_id, music_reason)'
            + ' SELECT DISTINCT ON (event_id) $1, $2, event_id, occurred_at, area, outcome, $3, request_id, music_reason'
            + ' FROM ROWS FROM (jsonb_to_recordset($4::jsonb) AS (event_id uuid, occurred_at timestamptz, area text, outcome text, request_id text, music_reason text))'
            + ' WITH ORDINALITY AS entry ORDER BY event_id, ordinality'
            + ' ON CONFLICT (scope_id, device_id, event_id) DO UPDATE SET music_reason = EXCLUDED.music_reason'
            + ' WHERE EXCLUDED.music_reason IS NOT NULL'
            + ' AND (location_console_diagnostic_events.music_reason IS NULL OR location_console_diagnostic_events.music_reason = EXCLUDED.music_reason)'
            + ' AND location_console_diagnostic_events.area = EXCLUDED.area'
            + ' AND location_console_diagnostic_events.outcome = EXCLUDED.outcome'
            + ' AND location_console_diagnostic_events.occurred_at = EXCLUDED.occurred_at'
            + ' AND location_console_diagnostic_events.request_id IS NOT DISTINCT FROM EXCLUDED.request_id'
            + ' RETURNING event_id, music_reason',
            [scopeId, deviceId, version, JSON.stringify(rows)],
        );
        return stored?.rows;
    });
}

function createLocationConsoleDiagnosticLookup(pool) {
    return async function lookup({ scopeId, actorId }, lookupId) {
        if (typeof lookupId !== 'string' || (!REQUEST_ID.test(lookupId) && !/^[0-9a-f]{8}$/i.test(lookupId)))
            return { status: 'invalid' };
        const id = lookupId.toLowerCase();
        const { rows: [found] } = await pool.query(`WITH allowed AS (
            SELECT 1 FROM location_console_audio_permissions p JOIN users u ON u.id = p.user_id
            WHERE p.scope_id=$1 AND p.user_id=$2 AND p.can_manage AND u.is_active IS NOT FALSE
        ), matches AS (
            SELECT DISTINCT request_id FROM location_console_diagnostic_events
            WHERE scope_id=$1 AND EXISTS (SELECT 1 FROM allowed)
                AND (CASE WHEN length($3::text)=32 THEN request_id=$3 ELSE right(request_id,8)=$3 END)
            LIMIT 2
        ), events AS (
            SELECT scope_id, device_id, event_id, occurred_at, received_at, area, outcome, app_version, request_id, music_reason
            FROM location_console_diagnostic_events
            WHERE scope_id=$1 AND request_id=(SELECT request_id FROM matches LIMIT 1)
                AND (SELECT count(*) FROM matches)=1
            ORDER BY received_at, event_id LIMIT 201
        )
        SELECT EXISTS (SELECT 1 FROM allowed) AS allowed,
            (SELECT count(*)::int FROM matches) AS matches,
            coalesce((SELECT jsonb_agg(events ORDER BY received_at,event_id) FROM events), '[]'::jsonb) AS events`,
        [scopeId, actorId, id]);
        if (!found.allowed) return { status: 'forbidden' };
        if (!found.matches) return { status: 'missing' };
        if (found.matches > 1) return { status: 'ambiguous' };
        return { status: 'ok', report: {
            ...exportLocationConsoleRequest(found.events.slice(0, 200), id), truncated: found.events.length > 200,
        } };
    };
}

module.exports = { createLocationConsoleDiagnosticCollector, createLocationConsoleDiagnosticIngest,
    createLocationConsoleDiagnosticLookup, exportLocationConsoleRequest };
