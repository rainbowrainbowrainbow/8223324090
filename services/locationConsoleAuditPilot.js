'use strict';

const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const retentionMs = 30 * 24 * 60 * 60_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const auditFields = ['id', 'timestamp', 'action', 'method', 'operatorId', 'deviceId', 'locationId'];
const actions = new Set(['sign-in', 'sign-out', 'exit', 'switch', 'expired', 'revoked', 'unverified']);
const digest = value => createHash('sha256').update(value).digest();

function normalize(event, config, time) {
    if (!event || typeof event !== 'object' || Array.isArray(event)
        || Object.keys(event).length !== auditFields.length || !auditFields.every(field => Object.hasOwn(event, field))
        || typeof event.id !== 'string' || !uuid.test(event.id)
        || event.deviceId !== config.deviceId || event.locationId !== config.locationId
        || !config.operatorIds.has(event.operatorId) || !actions.has(event.action)
        || !['online', 'offline'].includes(event.method)
        || typeof event.timestamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|\+00:00)$/.test(event.timestamp))
        return null;
    const stamp = Date.parse(event.timestamp);
    if (!Number.isFinite(stamp) || stamp < time - retentionMs || stamp > time + 60_000) return null;
    return Object.fromEntries(auditFields.map(field => [field, event[field]]));
}

function normalizeOperatorAuditBatch(body, config, time) {
    if (!body || Object.keys(body).length !== 1 || !Array.isArray(body.events)
        || body.events.length < 1 || body.events.length > 32) return null;
    const events = body.events.map(event => normalize(event, config, time));
    return events.includes(null) || new Set(events.map(event => event.id)).size !== events.length ? null : events;
}

function createLocationConsoleAuditPilot({ directory, deviceToken, config, now }) {
    if (!path.isAbsolute(directory) || !/^[A-Za-z0-9_-]{32,128}$/.test(deviceToken))
        throw new Error('Invalid isolated Windows operator audit configuration');
    const secret = digest(deviceToken);

    function authenticated(header) {
        const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(header || '');
        return match !== null && timingSafeEqual(secret, digest(match[1]));
    }

    async function receive(body) {
        const events = normalizeOperatorAuditBatch(body, config, now());
        if (!events) return null;
        await fs.mkdir(directory, { recursive: true });
        const acceptedIds = [];
        for (const event of events) {
            const canonical = JSON.stringify(event);
            const destination = path.join(directory, event.id + '.json');
            const temporary = path.join(directory, event.id + '.' + randomUUID() + '.tmp');
            try {
                const file = await fs.open(temporary, 'wx', 0o600);
                try {
                    await file.writeFile(canonical, 'utf8');
                    await file.sync();
                } finally { await file.close(); }
                try { await fs.link(temporary, destination); }
                catch (error) {
                    if (error.code !== 'EEXIST') throw error;
                    if (await fs.readFile(destination, 'utf8') !== canonical) return { conflict: true };
                }
                acceptedIds.push(event.id);
            } finally { await fs.rm(temporary, { force: true }); }
        }
        return { acceptedIds };
    }
    return { authenticated, receive };
}

module.exports = { createLocationConsoleAuditPilot, normalizeOperatorAuditBatch };
