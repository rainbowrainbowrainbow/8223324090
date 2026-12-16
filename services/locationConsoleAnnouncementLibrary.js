'use strict';

const { createHash } = require('node:crypto');

// One CRM announcement library per location (stage 3). A location has a library when
// its location_console_announcement_libraries row exists; the Windows PCs then replace
// their local slots with the pinned items. The revision is a deterministic digest of the
// pinned items, recomputed in the same transaction as every pin write, and is opaque to
// the PCs.
const REVISION_PREFIX = 'eg-ann-lib-v1\n';
const MAX_ITEM_BYTES = 10 * 1024 * 1024;
const MAX_NAME_LENGTH = 64;
const EXT_CONTENT_TYPES = Object.freeze({ mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac' });
const CONTENT_TYPES = new Set(['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/mp4', 'audio/x-m4a', 'audio/aac']);
const SHA256 = /^[a-f0-9]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const SUMMARY_TTL_MS = 1000;

const PIN_REASONS = Object.freeze({
    request: 'request',
    soundMissing: 'sound_missing',
    notInDatabase: 'not_in_database',
    unsupportedFormat: 'unsupported_format',
    blobMissing: 'blob_missing',
    tooLarge: 'too_large',
    nameInvalid: 'name_invalid',
    slotEmpty: 'slot_empty',
});

function libraryRevision(pins) {
    const hash = createHash('sha256').update(REVISION_PREFIX, 'utf8');
    for (const pin of [...pins].sort((a, b) => a.slot - b.slot))
        hash.update(`${pin.slot}\t${pin.soundId}\t${pin.name}\t${pin.sha256}\t${pin.size}\t${pin.ext}\n`, 'utf8');
    return hash.digest('hex');
}

// Stable per pinned content: a re-pin of other bytes into the same slot yields a new id,
// so a stale CRM page can never start a different sound than the one it showed.
function libraryItemId(pin) {
    return `${pin.slot}-${pin.sha256.slice(0, 16)}`;
}

function validSha256(value) {
    return typeof value === 'string' && SHA256.test(value);
}

// Display names are compared by UTF-16 length so the Windows validator (1..64 chars)
// accepts every name the CRM stores.
function normalizeDisplayName(value) {
    if (typeof value !== 'string') return null;
    const name = value.trim();
    if (!name || name.length > MAX_NAME_LENGTH || CONTROL.test(name)) return null;
    return name;
}

function defaultDisplayName(soundName) {
    let name = String(soundName ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
    if (name.length > MAX_NAME_LENGTH) name = shortenDisplayName(name);
    return name || null;
}

// Cuts a long name to MAX_NAME_LENGTH code units ending in "…": at the last word
// boundary when that keeps at least half the room, otherwise mid-word.
function shortenDisplayName(name) {
    let cut = name.slice(0, MAX_NAME_LENGTH - 1);
    if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
    const space = cut.lastIndexOf(' ');
    if (space >= MAX_NAME_LENGTH / 2 && !/\s/.test(name[cut.length] ?? ' ')) cut = cut.slice(0, space);
    cut = cut.replace(/[\s,.;:!?—–-]+$/, '');
    return cut ? cut + '…' : '';
}

function fileExtension(...names) {
    for (const value of names) {
        const match = /\.([a-z0-9]{1,8})$/i.exec(String(value ?? '').split(/[?#]/)[0]);
        if (match) return match[1].toLowerCase();
    }
    return '';
}

// Decide whether a sound can be pinned and snapshot its file facts. `sound` carries the
// sounds row and its blob columns (blob_* are null when the blob row is missing).
function pinnableSnapshot(sound) {
    if (!sound) return { reason: PIN_REASONS.soundMissing };
    if (sound.storage_provider !== 'postgres') return { reason: PIN_REASONS.notInDatabase };
    const ext = fileExtension(sound.storage_key, sound.filename);
    if (!Object.hasOwn(EXT_CONTENT_TYPES, ext)) return { reason: PIN_REASONS.unsupportedFormat };
    const size = Number(sound.blob_file_size);
    if (sound.blob_file_size == null || !validSha256(sound.blob_checksum_sha256) || !Number.isSafeInteger(size) || size < 1)
        return { reason: PIN_REASONS.blobMissing };
    if (size > MAX_ITEM_BYTES) return { reason: PIN_REASONS.tooLarge };
    const blobType = String(sound.blob_content_type ?? '').split(';')[0].trim().toLowerCase();
    const duration = Number(sound.duration);
    const durationMs = Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.round(duration * 1000)) : null;
    return {
        snapshot: {
            sha256: sound.blob_checksum_sha256, size, ext,
            contentType: CONTENT_TYPES.has(blobType) ? blobType : EXT_CONTENT_TYPES[ext],
            durationMs: durationMs !== null && durationMs <= 2_147_483_647 ? durationMs : null,
        },
    };
}

function matchesExpected(library, expectedRevision) {
    return library ? expectedRevision === library.revision : expectedRevision === null;
}

// Pure pin decision. `library` is null when the location has no library row yet.
function planPin(library, pins, { slot, soundId, name, expectedRevision }, sound) {
    if (!matchesExpected(library, expectedRevision)) return { status: 'conflict' };
    const { reason, snapshot } = pinnableSnapshot(sound);
    if (reason) return { status: 'invalid', reason };
    const displayName = name === undefined || name === null ? defaultDisplayName(sound.name) : normalizeDisplayName(name);
    if (!displayName) return { status: 'invalid', reason: PIN_REASONS.nameInvalid };
    const pin = { slot, soundId, name: displayName, ...snapshot };
    const next = [...pins.filter(item => item.slot !== slot), pin].sort((a, b) => a.slot - b.slot);
    return { status: 'ok', pin, pins: next, revision: libraryRevision(next), replaced: pins.find(item => item.slot === slot) ?? null };
}

function planUnpin(library, pins, { slot, expectedRevision }) {
    if (!library || expectedRevision !== library.revision) return { status: 'conflict' };
    const removed = pins.find(item => item.slot === slot);
    if (!removed) return { status: 'invalid', reason: PIN_REASONS.slotEmpty };
    const next = pins.filter(item => item.slot !== slot);
    // Removing the last item turns the library off: the row goes away and the PCs fall
    // back to their local slots. The audit keeps the empty-library digest for that step.
    if (!next.length) return { status: 'ok', removed, pins: next, revision: null, off: true, auditRevision: libraryRevision(next) };
    return { status: 'ok', removed, pins: next, revision: libraryRevision(next), off: false, auditRevision: libraryRevision(next) };
}

function manifestItem(pin) {
    return {
        slot: pin.slot, itemId: libraryItemId(pin), name: pin.name, sha256: pin.sha256,
        size: pin.size, contentType: pin.contentType, ext: pin.ext, durationMs: pin.durationMs ?? null,
    };
}

// Device library report from the heartbeat; anything malformed is dropped.
function readLibraryReport(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (!['current', 'syncing', 'failed', 'offline'].includes(value.state)) return null;
    if (value.revision !== null && !validSha256(value.revision)) return null;
    return { revision: value.revision, state: value.state };
}

function deviceLibraryView(report, summary) {
    const revision = report?.revision ?? null;
    return { revision, state: report?.state ?? 'offline', current: revision !== null && revision === summary.revision };
}

const PIN_COLUMNS = `slot_number, sound_id, display_name, content_sha256, file_size, content_type, file_ext, duration_ms`;

function pinFromRow(row) {
    return {
        slot: Number(row.slot_number), soundId: Number(row.sound_id), name: row.display_name, sha256: row.content_sha256,
        size: Number(row.file_size), contentType: row.content_type, ext: row.file_ext,
        durationMs: row.duration_ms == null ? null : Number(row.duration_ms),
    };
}

function createPgAnnouncementLibrary(pool, { clock = Date.now, summaryTtlMs = SUMMARY_TTL_MS } = {}) {
    const summaries = new Map();

    async function write(scopeId, work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query(result.status === 'ok' ? 'COMMIT' : 'ROLLBACK');
            return result;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch { /* Preserve the original error. */ }
            throw error;
        } finally {
            summaries.delete(scopeId);
            client.release();
        }
    }

    async function lockedLibrary(client, scopeId) {
        const { rows: [row] } = await client.query(
            'SELECT revision FROM location_console_announcement_libraries WHERE scope_id = $1 FOR UPDATE', [scopeId]);
        return row ? { revision: row.revision } : null;
    }

    async function readPins(query, scopeId) {
        const { rows } = await query.query(
            `SELECT ${PIN_COLUMNS} FROM location_console_announcement_pins WHERE scope_id = $1 ORDER BY slot_number`, [scopeId]);
        return rows.map(pinFromRow);
    }

    async function saveLibrary(client, scopeId, actorId, plan, created) {
        if (created) {
            await client.query(`
                INSERT INTO location_console_announcement_libraries (scope_id, revision, item_count, updated_by)
                VALUES ($1, $2, $3, $4)
            `, [scopeId, plan.revision, plan.pins.length, actorId]);
        } else {
            await client.query(`
                UPDATE location_console_announcement_libraries
                SET revision = $2, item_count = $3, updated_by = $4, updated_at = now()
                WHERE scope_id = $1
            `, [scopeId, plan.revision, plan.pins.length, actorId]);
        }
    }

    return {
        async pin(scopeId, actorId, input) {
            return write(scopeId, async client => {
                let library = await lockedLibrary(client, scopeId);
                let created = false;
                if (!library && input.expectedRevision === null) {
                    // Serialize concurrent first pins: the loser waits here and then sees the row.
                    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['eg-ann-lib:' + scopeId]);
                    library = await lockedLibrary(client, scopeId);
                    created = !library;
                }
                const pins = await readPins(client, scopeId);
                const { rows: [sound] } = await client.query(`
                    SELECT s.id, s.name, s.filename, s.storage_provider, s.storage_key, s.duration,
                        b.file_size AS blob_file_size, b.checksum_sha256 AS blob_checksum_sha256,
                        b.content_type AS blob_content_type
                    FROM sounds s
                    LEFT JOIN sound_upload_blobs b ON b.storage_key = s.storage_key
                    WHERE s.id = $1
                    FOR SHARE OF s
                `, [input.soundId]);
                const plan = planPin(library, pins, input, sound);
                if (plan.status !== 'ok') return plan;
                const { pin } = plan;
                await client.query(`
                    INSERT INTO location_console_announcement_pins (scope_id, ${PIN_COLUMNS}, pinned_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                    ON CONFLICT (scope_id, slot_number) DO UPDATE SET
                        sound_id = EXCLUDED.sound_id, display_name = EXCLUDED.display_name,
                        content_sha256 = EXCLUDED.content_sha256, file_size = EXCLUDED.file_size,
                        content_type = EXCLUDED.content_type, file_ext = EXCLUDED.file_ext,
                        duration_ms = EXCLUDED.duration_ms, pinned_by = EXCLUDED.pinned_by, pinned_at = now()
                `, [scopeId, pin.slot, pin.soundId, pin.name, pin.sha256, pin.size, pin.contentType, pin.ext, pin.durationMs, actorId]);
                await saveLibrary(client, scopeId, actorId, plan, created);
                await client.query(`
                    INSERT INTO location_console_announcement_pin_audit
                        (scope_id, actor_user_id, slot_number, sound_id, content_sha256, action, revision)
                    VALUES ($1, $2, $3, $4, $5, 'pin', $6)
                `, [scopeId, actorId, pin.slot, pin.soundId, pin.sha256, plan.revision]);
                return { status: 'ok', revision: plan.revision };
            });
        },
        async unpin(scopeId, actorId, input) {
            return write(scopeId, async client => {
                const library = await lockedLibrary(client, scopeId);
                const plan = planUnpin(library, library ? await readPins(client, scopeId) : [], input);
                if (plan.status !== 'ok') return plan;
                await client.query('DELETE FROM location_console_announcement_pins WHERE scope_id = $1 AND slot_number = $2',
                    [scopeId, input.slot]);
                if (plan.off) {
                    await client.query('DELETE FROM location_console_announcement_libraries WHERE scope_id = $1', [scopeId]);
                } else {
                    await saveLibrary(client, scopeId, actorId, plan, false);
                }
                await client.query(`
                    INSERT INTO location_console_announcement_pin_audit
                        (scope_id, actor_user_id, slot_number, sound_id, content_sha256, action, revision)
                    VALUES ($1, $2, $3, $4, $5, 'unpin', $6)
                `, [scopeId, actorId, plan.removed.slot, plan.removed.soundId, plan.removed.sha256, plan.auditRevision]);
                return { status: 'ok', revision: plan.revision };
            });
        },
        // Creates the library from imported items inside the caller's transaction (stage 3b).
        // Serialized with first pins through the same advisory lock; refused when the location
        // already has a library. Audit rows use the 'import' action; the import row keeps
        // the rest of the provenance (actor, result slots, revision).
        async createFromImport(client, scopeId, actorId, pins) {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['eg-ann-lib:' + scopeId]);
            if (await lockedLibrary(client, scopeId)) return { status: 'conflict' };
            const sorted = [...pins].sort((a, b) => a.slot - b.slot);
            if (!sorted.length || sorted.length > 99) return { status: 'invalid', reason: PIN_REASONS.request };
            const plan = { pins: sorted, revision: libraryRevision(sorted) };
            for (const pin of sorted) {
                await client.query(`
                    INSERT INTO location_console_announcement_pins (scope_id, ${PIN_COLUMNS}, pinned_by)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                `, [scopeId, pin.slot, pin.soundId, pin.name, pin.sha256, pin.size, pin.contentType, pin.ext, pin.durationMs ?? null, actorId]);
            }
            await saveLibrary(client, scopeId, actorId, plan, true);
            for (const pin of sorted) {
                await client.query(`
                    INSERT INTO location_console_announcement_pin_audit
                        (scope_id, actor_user_id, slot_number, sound_id, content_sha256, action, revision)
                    VALUES ($1, $2, $3, $4, $5, 'import', $6)
                `, [scopeId, actorId, pin.slot, pin.soundId, pin.sha256, plan.revision]);
            }
            summaries.delete(scopeId);
            return { status: 'ok', revision: plan.revision };
        },
        // Drops the memoised poll summary (after a write made outside this service).
        forget(scopeId) { summaries.delete(scopeId); },
        // Device manifest; null when the location has no library.
        async manifest(scopeId) {
            const { rows: [library] } = await pool.query(
                'SELECT revision FROM location_console_announcement_libraries WHERE scope_id = $1', [scopeId]);
            if (!library) return null;
            const pins = await readPins(pool, scopeId);
            return { revision: library.revision, items: pins.map(manifestItem) };
        },
        // CRM view: the manifest plus the current sound names, read in one snapshot.
        async view(scopeId) {
            const { rows } = await pool.query(`
                SELECT l.revision, p.slot_number, p.sound_id, p.display_name, p.content_sha256, p.file_size,
                    p.content_type, p.file_ext, p.duration_ms, s.name AS sound_name
                FROM location_console_announcement_libraries l
                LEFT JOIN location_console_announcement_pins p ON p.scope_id = l.scope_id
                LEFT JOIN sounds s ON s.id = p.sound_id
                WHERE l.scope_id = $1
                ORDER BY p.slot_number
            `, [scopeId]);
            if (!rows.length) return null;
            return {
                revision: rows[0].revision,
                items: rows.filter(row => row.slot_number != null).map(row => {
                    const pin = pinFromRow(row);
                    return { ...manifestItem(pin), soundId: pin.soundId, soundName: row.sound_name ?? null };
                }),
            };
        },
        async findItem(scopeId, itemId) {
            const match = /^([1-9][0-9]?)-([a-f0-9]{16})$/.exec(String(itemId));
            if (!match) return null;
            const { rows: [row] } = await pool.query(`
                SELECT ${PIN_COLUMNS} FROM location_console_announcement_pins
                WHERE scope_id = $1 AND slot_number = $2 AND left(content_sha256, 16) = $3
            `, [scopeId, Number(match[1]), match[2]]);
            return row ? pinFromRow(row) : null;
        },
        // Bytes of a pinned file, only when that hash is pinned for the scope and the stored
        // blob still hashes to it.
        async file(scopeId, sha256) {
            if (!validSha256(sha256)) return null;
            const { rows: [row] } = await pool.query(`
                SELECT p.content_type, p.file_size, b.data
                FROM location_console_announcement_pins p
                JOIN sounds s ON s.id = p.sound_id
                JOIN sound_upload_blobs b ON b.storage_key = s.storage_key AND b.checksum_sha256 = p.content_sha256
                WHERE p.scope_id = $1 AND p.content_sha256 = $2
                LIMIT 1
            `, [scopeId, sha256]);
            if (!row?.data) return null;
            const data = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
            if (data.length !== Number(row.file_size) || createHash('sha256').update(data).digest('hex') !== sha256) return null;
            return { data, contentType: row.content_type, size: data.length };
        },
        // Poll summary, memoised briefly because every PC polls every 300 ms.
        summary(scopeId) {
            const now = clock();
            const cached = summaries.get(scopeId);
            if (cached && now - cached.at < summaryTtlMs && now >= cached.at) return cached.value;
            const value = pool.query(
                'SELECT revision, item_count FROM location_console_announcement_libraries WHERE scope_id = $1', [scopeId],
            ).then(({ rows: [row] }) => row ? { revision: row.revision, count: Number(row.item_count) } : null);
            summaries.set(scopeId, { at: now, value });
            value.catch(() => { if (summaries.get(scopeId)?.value === value) summaries.delete(scopeId); });
            return value;
        },
    };
}

module.exports = {
    MAX_ITEM_BYTES, PIN_REASONS, EXT_CONTENT_TYPES,
    libraryRevision, libraryItemId, normalizeDisplayName, defaultDisplayName, pinnableSnapshot,
    planPin, planUnpin, manifestItem, readLibraryReport, deviceLibraryView, validSha256,
    createPgAnnouncementLibrary,
};
