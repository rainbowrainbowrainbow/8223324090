'use strict';

const fs = require('node:fs/promises');
const { createLocationConsoleDiagnosticCollector } = require('../../services/locationConsoleDiagnostics');

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 2_000;
const eventKey = row => JSON.stringify([row.scope_id, row.device_id, row.event_id.toLowerCase()]);

async function createPilotDiagnosticIngest(fileName) {
    let events = [];
    try {
        events = JSON.parse(await fs.readFile(fileName, 'utf8'));
        if (!Array.isArray(events)) throw new Error('Invalid diagnostic fixture.');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    let sequence = Promise.resolve();

    return createLocationConsoleDiagnosticCollector(({ scopeId, deviceId, version, rows }) => {
        const work = sequence.then(async () => {
            const now = Date.now();
            const receivedAt = new Date(now).toISOString();
            const cutoff = new Date(now - RETENTION_MS).toISOString();
            const retained = new Map(events.filter(row => row.received_at >= cutoff)
                .map(row => [eventKey(row), row]));
            for (const row of rows) {
                const entry = { ...row, scope_id: scopeId, device_id: deviceId, app_version: version, received_at: receivedAt };
                const key = eventKey(entry);
                const existing = retained.get(key);
                if (!existing) retained.set(key, entry);
                else if (!existing.music_reason && entry.music_reason
                    && existing.area === entry.area && existing.outcome === entry.outcome
                    && existing.occurred_at === entry.occurred_at && existing.request_id === entry.request_id) {
                    retained.set(key, { ...existing, music_reason: entry.music_reason });
                }
            }
            const next = [...retained.values()].slice(-MAX_EVENTS);
            const persisted = next.filter(row => row.scope_id === scopeId && row.device_id === deviceId && row.music_reason);
            if (next.length === events.length && next.every((row, index) => row === events[index])) return persisted;
            const temporary = fileName + '.tmp';
            const file = await fs.open(temporary, 'w', 0o600);
            try {
                await file.writeFile(JSON.stringify(next, null, 2) + '\n');
                await file.sync();
            } finally {
                await file.close();
            }
            await fs.rename(temporary, fileName);
            events = next;
            return persisted;
        });
        sequence = work.catch(() => {});
        return work;
    });
}

module.exports = { createPilotDiagnosticIngest };
