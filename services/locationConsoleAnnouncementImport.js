'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { MAX_ITEM_BYTES, EXT_CONTENT_TYPES, normalizeDisplayName, validSha256 } = require('./locationConsoleAnnouncementLibrary');

// Stage 3b: before a location's CRM library is turned on, a library manager copies the
// current PC's own announcement slots into the CRM in one action.
//
//   web/bot  -> start(): library off, device of the scope online, one active import per scope
//   PC poll  <- announcementImport { id, maxBytes, extensions } (only that PC, only while active)
//   PC       -> PUT  .../announcement-import/:id/slots/:n   (raw bytes, verified, kept pending)
//   PC       -> POST .../announcement-import/:id/complete   (one transaction: sounds + pins)
//
// Pending files live in location_console_announcement_import_files (migration 465) and are
// dropped when the import completes, fails or expires.
const IMPORT_TTL_MS = 10 * 60_000;
const POLL_TTL_MS = 1000;
const EXTENSIONS = Object.freeze(['mp3', 'wav', 'm4a', 'aac']);
const ACTIVE = new Set(['requested', 'uploading']);
const FINAL = new Set(['completed', 'failed', 'expired']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,100}$/;
const REASON = /^[a-z_]{1,40}$/;
// Raw body limit of the upload route: a little above the item limit so an oversize file
// is answered with AUDIO_IMPORT_TOO_LARGE instead of a parser error.
const UPLOAD_BODY_LIMIT = MAX_ITEM_BYTES + 512 * 1024;

function pollField(importId) {
    return { id: importId, maxBytes: MAX_ITEM_BYTES, extensions: [...EXTENSIONS] };
}

function validImportId(value) {
    return typeof value === 'string' && UUID.test(value);
}

function validSlot(value) {
    return Number.isInteger(value) && value >= 1 && value <= 99;
}

function readSlotParam(value) {
    if (typeof value !== 'string' || !/^[1-9][0-9]?$/.test(value)) return null;
    return Number(value);
}

// Upload headers -> { ext, name, sha256, contentType } or { code } (400).
function readUploadHeaders(get) {
    const ext = String(get('x-file-ext') ?? '').trim().toLowerCase();
    if (!EXTENSIONS.includes(ext)) return { code: 'AUDIO_IMPORT_BAD_EXT' };
    let decoded;
    try { decoded = decodeURIComponent(String(get('x-slot-name') ?? '')); } catch { return { code: 'AUDIO_IMPORT_BAD_NAME' }; }
    const name = normalizeDisplayName(decoded);
    if (!name) return { code: 'AUDIO_IMPORT_BAD_NAME' };
    const sha256 = String(get('x-content-sha256') ?? '').trim();
    if (!validSha256(sha256)) return { code: 'AUDIO_IMPORT_SHA_MISMATCH' };
    const declared = get('content-length');
    if (declared !== undefined && Number(declared) > MAX_ITEM_BYTES) return { code: 'AUDIO_IMPORT_TOO_LARGE' };
    // The PC sends audio/mpeg|wav|mp4|aac; the stored type follows the validated extension.
    return { ext, name, sha256, contentType: EXT_CONTENT_TYPES[ext] };
}

// Verifies the received bytes against the headers -> null or an error code.
function checkUploadBody(data, headers) {
    if (!Buffer.isBuffer(data) || data.length < 1) return 'AUDIO_IMPORT_EMPTY';
    if (data.length > MAX_ITEM_BYTES) return 'AUDIO_IMPORT_TOO_LARGE';
    if (createHash('sha256').update(data).digest('hex') !== headers.sha256) return 'AUDIO_IMPORT_SHA_MISMATCH';
    return null;
}

// Completion report from the PC -> [{ slot, name, state, reason? }] or null when malformed.
function readCompleteReport(body) {
    const slots = body?.slots;
    if (!Array.isArray(slots) || slots.length > 99) return null;
    const seen = new Set();
    const result = [];
    for (const entry of slots) {
        if (!entry || typeof entry !== 'object' || !validSlot(entry.slot) || seen.has(entry.slot)) return null;
        if (entry.state !== 'uploaded' && entry.state !== 'skipped') return null;
        seen.add(entry.slot);
        const name = typeof entry.name === 'string' ? normalizeDisplayName(entry.name) ?? clip(entry.name) : null;
        const reason = typeof entry.reason === 'string' && REASON.test(entry.reason) ? entry.reason : null;
        result.push({ slot: entry.slot, name, state: entry.state, ...(entry.state === 'skipped' && { reason: reason ?? 'unknown' }) });
    }
    return result.sort((a, b) => a.slot - b.slot);
}

function clip(value) {
    const name = String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64).trim();
    return name || null;
}

// Pure completion decision: a slot is imported when the PC reports it uploaded and its
// verified file is pending; everything else is listed as skipped with a reason.
function planImport(report, files) {
    const pending = new Map(files.map(file => [file.slot, file]));
    const reported = new Set(report.map(entry => entry.slot));
    const toImport = [];
    const slots = [];
    for (const entry of report) {
        const file = pending.get(entry.slot);
        if (entry.state === 'uploaded' && file) {
            toImport.push(file);
            slots.push({ slot: entry.slot, name: file.name, state: 'imported' });
        } else if (entry.state === 'uploaded') {
            slots.push({ slot: entry.slot, name: entry.name, state: 'skipped', reason: 'upload_missing' });
        } else {
            slots.push({ slot: entry.slot, name: entry.name ?? file?.name ?? null, state: 'skipped', reason: entry.reason });
        }
    }
    for (const file of files) {
        if (!reported.has(file.slot)) slots.push({ slot: file.slot, name: file.name, state: 'skipped', reason: 'not_reported' });
    }
    slots.sort((a, b) => a.slot - b.slot);
    return { toImport: toImport.sort((a, b) => a.slot - b.slot), slots };
}

// After a failure nothing is imported: every slot is listed as skipped.
function failedSlots(slots, reason) {
    return slots.map(entry => entry.state === 'imported' ? { slot: entry.slot, name: entry.name, state: 'skipped', reason } : entry);
}

function wavDurationMs(data) {
    if (!Buffer.isBuffer(data) || data.length < 44 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE')
        return null;
    let offset = 12;
    let byteRate = 0;
    while (offset + 8 <= data.length) {
        const id = data.toString('ascii', offset, offset + 4);
        const size = data.readUInt32LE(offset + 4);
        if (id === 'fmt ' && size >= 16 && offset + 24 <= data.length) byteRate = data.readUInt32LE(offset + 16);
        if (id === 'data') {
            if (!byteRate) return null;
            const ms = Math.round(Math.min(size, data.length - offset - 8) * 1000 / byteRate);
            return ms > 0 && ms <= 2_147_483_647 ? ms : null;
        }
        offset += 8 + size + (size % 2);
    }
    return null;
}

function statusView(row, uploaded = 0) {
    const view = {
        importId: row.id, state: row.state, deviceId: row.device_id,
        slots: Array.isArray(row.result_slots) ? row.result_slots : [],
        expiresAt: new Date(row.expires_at).toISOString(),
    };
    if (ACTIVE.has(row.state)) view.uploaded = uploaded;
    if (row.revision) view.revision = row.revision;
    if (row.failure_reason) view.reason = row.failure_reason;
    return view;
}

// ── PostgreSQL store ───────────────────────────────────────────────────────────

function createPgAnnouncementImportStore(pool, { library, clock = Date.now, ttlMs = IMPORT_TTL_MS, pollTtlMs = POLL_TTL_MS,
    newId = () => randomUUID() } = {}) {
    if (!library || typeof library.createFromImport !== 'function') throw new TypeError('Announcement library is required.');
    const { prepareSoundUploadBlob, storeSoundUploadBlob } = require('./audioStorage');
    const actives = new Map();
    const at = () => new Date(clock());

    async function transaction(work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch { /* Preserve the original error. */ }
            throw error;
        } finally {
            client.release();
        }
    }

    // Marks an import finished and drops its pending files.
    async function finish(query, importId, state, { reason = null, slots, revision = null } = {}) {
        await query.query(`
            UPDATE location_console_announcement_imports
            SET state = $2, failure_reason = $3, result_slots = COALESCE($4::jsonb, result_slots), revision = $5,
                updated_at = $6, finished_at = $6
            WHERE id = $1
        `, [importId, state, reason, slots === undefined ? null : JSON.stringify(slots), revision, at()]);
        await query.query('DELETE FROM location_console_announcement_import_files WHERE import_id = $1', [importId]);
    }

    async function expireStale(query, scopeId) {
        const { rows } = await query.query(`
            SELECT id FROM location_console_announcement_imports
            WHERE scope_id = $1 AND state IN ('requested', 'uploading') AND expires_at <= $2
            FOR UPDATE SKIP LOCKED
        `, [scopeId, at()]);
        for (const row of rows) await finish(query, row.id, 'expired', { reason: 'expired' });
        if (rows.length) actives.delete(scopeId);
        return rows.length;
    }

    async function sweep(scopeId) {
        await transaction(client => expireStale(client, scopeId));
    }

    // Locks the import and checks it belongs to this PC and is still open.
    async function lockOpen(client, scopeId, deviceId, importId) {
        const { rows: [row] } = await client.query(`
            SELECT id, scope_id, device_id, actor_user_id, actor_name, state, expires_at
            FROM location_console_announcement_imports WHERE id = $1 FOR UPDATE
        `, [importId]);
        if (!row || row.scope_id !== scopeId) return { status: 'unknown' };
        if (row.device_id !== deviceId) return { status: 'wrong_device' };
        if (!ACTIVE.has(row.state)) return { status: row.state === 'expired' ? 'expired' : 'closed' };
        if (new Date(row.expires_at).getTime() <= clock()) {
            await finish(client, row.id, 'expired', { reason: 'expired' });
            actives.delete(scopeId);
            return { status: 'expired' };
        }
        return { status: 'ok', row };
    }

    return {
        ttlMs,
        async create({ scopeId, deviceId, requestId, actorId, actorName }) {
            const result = await transaction(async client => {
                const { rows: [same] } = await client.query(
                    'SELECT id, state FROM location_console_announcement_imports WHERE scope_id = $1 AND request_id = $2',
                    [scopeId, requestId]);
                if (same) return { status: 'ok', importId: same.id, reused: true };
                await expireStale(client, scopeId);
                // Same lock as first pins: an import never starts next to a library being created.
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['eg-ann-lib:' + scopeId]);
                const { rows: [libraryRow] } = await client.query(
                    'SELECT 1 FROM location_console_announcement_libraries WHERE scope_id = $1', [scopeId]);
                if (libraryRow) return { status: 'library_on' };
                const { rows: [active] } = await client.query(`
                    SELECT id FROM location_console_announcement_imports
                    WHERE scope_id = $1 AND state IN ('requested', 'uploading')
                `, [scopeId]);
                if (active) return { status: 'busy', importId: active.id };
                const id = newId();
                const now = clock();
                await client.query(`
                    INSERT INTO location_console_announcement_imports
                        (id, scope_id, device_id, request_id, actor_user_id, actor_name, state, created_at, updated_at, expires_at)
                    VALUES ($1, $2, $3, $4, $5, $6, 'requested', $7, $7, $8)
                `, [id, scopeId, deviceId, requestId, actorId, actorName ? String(actorName).slice(0, 100) : null,
                    new Date(now), new Date(now + ttlMs)]);
                return { status: 'ok', importId: id };
            }).catch(error => {
                // A concurrent request won the one-active-import index.
                if (error?.code === '23505') return { status: 'busy', importId: null };
                throw error;
            });
            actives.delete(scopeId);
            return result;
        },
        // The open import of the scope (after expiring stale ones), or null.
        async active(scopeId) {
            await sweep(scopeId);
            const { rows: [row] } = await pool.query(`
                SELECT id, device_id, state FROM location_console_announcement_imports
                WHERE scope_id = $1 AND state IN ('requested', 'uploading')
            `, [scopeId]);
            return row ? { importId: row.id, deviceId: row.device_id, state: row.state } : null;
        },
        // Poll field for one PC; memoised briefly because every PC polls every 300 ms.
        async pollField(scopeId, deviceId) {
            const now = clock();
            let cached = actives.get(scopeId);
            if (!cached || now - cached.at >= pollTtlMs || now < cached.at) {
                const value = pool.query(`
                    SELECT id, device_id, expires_at FROM location_console_announcement_imports
                    WHERE scope_id = $1 AND state IN ('requested', 'uploading')
                `, [scopeId]).then(({ rows: [row] }) => row ?? null);
                cached = { at: now, value };
                actives.set(scopeId, cached);
                value.catch(() => { if (actives.get(scopeId) === cached) actives.delete(scopeId); });
            }
            const row = await cached.value;
            if (!row) return null;
            if (new Date(row.expires_at).getTime() <= clock()) {
                sweep(scopeId).catch(() => {});
                return null;
            }
            return row.device_id === deviceId ? pollField(row.id) : null;
        },
        async status(scopeId, importId) {
            if (!validImportId(importId)) return null;
            await sweep(scopeId);
            const { rows: [row] } = await pool.query(`
                SELECT i.id, i.device_id, i.state, i.failure_reason, i.result_slots, i.revision, i.expires_at,
                    (SELECT count(*)::int FROM location_console_announcement_import_files f WHERE f.import_id = i.id) AS uploaded
                FROM location_console_announcement_imports i WHERE i.id = $1 AND i.scope_id = $2
            `, [importId, scopeId]);
            return row ? statusView(row, row.uploaded) : null;
        },
        // Cheap check before the body is read.
        async precheck(scopeId, deviceId, importId) {
            return transaction(async client => {
                const checked = await lockOpen(client, scopeId, deviceId, importId);
                return { status: checked.status };
            });
        },
        async upload({ scopeId, deviceId, importId, slot, name, sha256, contentType, ext, data }) {
            const result = await transaction(async client => {
                const checked = await lockOpen(client, scopeId, deviceId, importId);
                if (checked.status !== 'ok') return { status: checked.status };
                await client.query(`
                    INSERT INTO location_console_announcement_import_files
                        (import_id, slot_number, display_name, content_sha256, file_size, content_type, file_ext, data, uploaded_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    ON CONFLICT (import_id, slot_number) DO UPDATE SET
                        display_name = EXCLUDED.display_name, content_sha256 = EXCLUDED.content_sha256,
                        file_size = EXCLUDED.file_size, content_type = EXCLUDED.content_type, file_ext = EXCLUDED.file_ext,
                        data = EXCLUDED.data, uploaded_at = EXCLUDED.uploaded_at
                `, [importId, slot, name, sha256, data.length, contentType, ext, data, at()]);
                if (checked.row.state === 'requested') {
                    await client.query(`UPDATE location_console_announcement_imports SET state = 'uploading', updated_at = $2 WHERE id = $1`,
                        [importId, at()]);
                }
                return { status: 'ok' };
            });
            return result;
        },
        async complete({ scopeId, deviceId, importId, report, pcReason = null }) {
            let plan = null;
            try {
                const result = await transaction(async client => {
                    const checked = await lockOpen(client, scopeId, deviceId, importId);
                    if (checked.status !== 'ok') return { status: checked.status };
                    const { rows } = await client.query(`
                        SELECT slot_number, display_name, content_sha256, file_size, content_type, file_ext, data
                        FROM location_console_announcement_import_files WHERE import_id = $1 ORDER BY slot_number
                    `, [importId]);
                    const files = rows.map(row => ({
                        slot: Number(row.slot_number), name: row.display_name, sha256: row.content_sha256,
                        size: Number(row.file_size), contentType: row.content_type, ext: row.file_ext,
                        data: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data),
                    }));
                    plan = planImport(report, files);
                    if (!plan.toImport.length) {
                        // The PC may say why it sent nothing (e.g. library_active); otherwise nothing_uploaded.
                        const reason = pcReason === 'library_active' ? pcReason : 'nothing_uploaded';
                        await finish(client, importId, 'failed', { reason, slots: plan.slots });
                        return { status: 'failed', reason, slots: plan.slots };
                    }
                    const pins = [];
                    for (const file of plan.toImport) {
                        const durationMs = file.ext === 'wav' ? wavDurationMs(file.data) : null;
                        const prepared = prepareSoundUploadBlob(file.data, `announcement-${file.slot}.${file.ext}`, {
                            contentType: file.contentType, folder: 'sounds/imported',
                            storageKey: `sounds/imported/${importId}-${file.slot}.${file.ext}`, maxBytes: MAX_ITEM_BYTES,
                        });
                        if (prepared.checksum !== file.sha256) throw new Error('Pending import file changed.');
                        const { rows: [sound] } = await client.query(`
                            INSERT INTO sounds (
                                name, filename, file_path, url, category, duration, file_size, uploaded_by,
                                storage_provider, storage_bucket, storage_key, storage_url, storage_migrated_at
                            ) VALUES ($1, $2, $3, $4, 'announcement', $5, $6, $7, $8, $9, $10, $11, $12)
                            RETURNING id
                        `, [file.name, prepared.filename, prepared.publicUrl, prepared.publicUrl,
                            durationMs ? durationMs / 1000 : null, file.size, checked.row.actor_name || null,
                            prepared.provider, prepared.bucket, prepared.key, prepared.publicUrl, at()]);
                        await storeSoundUploadBlob(client, prepared, prepared.filename, {
                            soundId: sound.id, uploadedBy: checked.row.actor_name || null,
                        });
                        pins.push({
                            slot: file.slot, soundId: Number(sound.id), name: file.name, sha256: file.sha256, size: file.size,
                            contentType: file.contentType, ext: file.ext, durationMs,
                        });
                    }
                    const created = await library.createFromImport(client, scopeId, checked.row.actor_user_id ?? null, pins);
                    if (created.status !== 'ok') {
                        const error = new Error('The location library is already on.');
                        error.importReason = created.status === 'conflict' ? 'library_on' : 'invalid';
                        throw error;
                    }
                    await finish(client, importId, 'completed', { slots: plan.slots, revision: created.revision });
                    return { status: 'completed', revision: created.revision, slots: plan.slots };
                });
                return result;
            } catch (error) {
                // Nothing was pinned (the transaction rolled back): record the failure and drop
                // the pending files.
                const reason = error?.importReason ?? 'error';
                if (!plan) throw error;
                const slots = failedSlots(plan.slots, 'import_failed');
                await transaction(client => finish(client, importId, 'failed', { reason, slots }));
                return { status: 'failed', reason, slots };
            } finally {
                actives.delete(scopeId);
                library.forget?.(scopeId);
            }
        },
    };
}

// ── Coordinator used by the web pult and the bot ───────────────────────────────

function createAnnouncementImportService({ store, routing, library }) {
    if (!store || !routing || !library) throw new TypeError('Import store, routing and library are required.');

    // The PC a new import reads from: the requested one, else the executing PC.
    async function source(scopeId, deviceId) {
        const playback = await routing.playbackView(scopeId);
        const devices = Array.isArray(playback?.devices) ? playback.devices : [];
        const target = deviceId ?? playback?.executor?.deviceId ?? null;
        const device = target ? devices.find(entry => entry.deviceId === target) : null;
        return { target, device, devices };
    }

    return {
        store,
        async defaultSource(scopeId) {
            const { device } = await source(scopeId);
            return device && device.online === true
                ? { deviceId: device.deviceId, machineName: device.machineName ?? null } : null;
        },
        async start({ scopeId, deviceId, requestId, actorId, actorName }) {
            if (!REQUEST_ID.test(String(requestId ?? '')) || (deviceId !== undefined && !REQUEST_ID.test(String(deviceId))))
                return { status: 'invalid' };
            if (await library.view(scopeId)) return { status: 'library_on' };
            const { target, device } = await source(scopeId, deviceId);
            if (!target || !device || device.online !== true) return { status: 'device_offline' };
            const result = await store.create({ scopeId, deviceId: target, requestId, actorId, actorName });
            return result.status === 'ok'
                ? { ...result, deviceId: target, machineName: device.machineName ?? null } : result;
        },
        status: (scopeId, importId) => store.status(scopeId, importId),
        active: scopeId => store.active(scopeId),
    };
}

module.exports = {
    IMPORT_TTL_MS, EXTENSIONS, UPLOAD_BODY_LIMIT, ACTIVE, FINAL,
    pollField, validImportId, readSlotParam, readUploadHeaders, checkUploadBody, readCompleteReport, planImport,
    failedSlots, wavDurationMs, statusView, createPgAnnouncementImportStore, createAnnouncementImportService,
};
