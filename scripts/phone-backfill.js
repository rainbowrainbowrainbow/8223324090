#!/usr/bin/env node
'use strict';

/**
 * One-time normalization of stored phones in customers.phone and leads.phone
 * to the canonical +380XXXXXXXXX form (X-01, Red block PHONE-BACKFILL).
 * Uses the live S1 normalizer (services/phone.js); it does not add new rules.
 *
 * Default mode is a read-only dry-run. It prints only row ids and counts:
 * canonical / convert / junk / empty per table, the ids to convert, the junk
 * ids (never changed) and collision groups. No names or phones are printed.
 *
 *   node scripts/phone-backfill.js [--business event_genix] [--table customers|leads]
 *                                  [--convert-lead-collisions] [--json] [--out plan.json]
 *
 * A collision is a row whose normalized number would equal the number of
 * another row in the same table and business. Colliding rows are skipped and
 * reported (customer collisions go to CUSTOMER-MERGE). Lead duplicates have no
 * uniqueness rule, so --convert-lead-collisions may convert them anyway.
 *
 * Archived rows (archived_at) are included: archive is reversible, and a
 * restored record should come back with a normalized phone. Their count is
 * reported separately.
 *
 * The plan file holds ids and SHA-256 fingerprints of the old and new value,
 * never the phones themselves.
 *
 * Apply (only inside the approved PHONE-BACKFILL block):
 *
 *   node scripts/phone-backfill.js --apply --plan plan.json [--rollback-out <file>]
 *
 * Apply first writes a rollback file (table, id -> old phone) outside the
 * repository (default %USERPROFILE%\.eventgenix\phone-backfill-rollback-<ts>.json),
 * then updates one row per statement:
 *   UPDATE <table> SET phone = $new WHERE id = $1 AND phone = $old AND <business>
 * A row whose phone changed since the dry-run (fingerprint differs), that now
 * collides, or that no longer converts is skipped. Only the phone column changes.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { normalizePhone, normalizedPhoneSql } = require('../services/phone');

const DEFAULT_BUSINESS = 'event_genix';
const PLAN_VERSION = 1;
const PLAN_KIND = 'phone-backfill';
const TABLES = Object.freeze(['customers', 'leads']);
const REPO_ROOT = path.resolve(__dirname, '..');

function loadEnvFile() {
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
        let value = match[2].trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1);
        }
        process.env[match[1]] = value;
    }
}

function parseArgs(argv) {
    const args = argv.slice(2);
    const value = name => {
        const exact = args.find(arg => arg.startsWith(`${name}=`));
        if (exact) return exact.slice(name.length + 1);
        const index = args.indexOf(name);
        return index >= 0 && args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : null;
    };
    const table = value('--table');
    return {
        apply: args.includes('--apply'),
        json: args.includes('--json'),
        convertLeadCollisions: args.includes('--convert-lead-collisions'),
        business: value('--business') || DEFAULT_BUSINESS,
        tables: table ? [table] : [...TABLES],
        out: value('--out'),
        plan: value('--plan'),
        rollbackOut: value('--rollback-out')
    };
}

function fingerprint(value) {
    return crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

/**
 * Pure: classifies one stored phone with the S1 normalizer.
 * empty     - null or blank;
 * canonical - already stored as the canonical E.164 string;
 * convert   - a valid number stored in another format (0…, 380…, spaces);
 * junk      - not a usable number; never changed.
 */
function classifyPhone(raw) {
    const text = raw === null || raw === undefined ? '' : String(raw);
    if (!text.trim()) return { kind: 'empty', digits: '', e164: null };
    const normalized = normalizePhone(text);
    if (!normalized.valid) return { kind: 'junk', digits: '', e164: null };
    if (text === normalized.e164) return { kind: 'canonical', digits: normalized.digits, e164: normalized.e164 };
    return { kind: 'convert', digits: normalized.digits, e164: normalized.e164 };
}

/**
 * Pure: builds the per-table plan from `{ id, phone, archived }` rows.
 */
function buildTablePlan(table, rows = [], { skipCollisions = true } = {}) {
    const counts = { scanned: 0, canonical: 0, convert: 0, junk: 0, empty: 0, collisions: 0, archivedScanned: 0 };
    const classified = [];
    const byDigits = new Map();
    for (const row of rows) {
        const id = Number(row.id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        counts.scanned += 1;
        if (row.archived) counts.archivedScanned += 1;
        const result = classifyPhone(row.phone);
        counts[result.kind] += 1;
        const entry = { id, raw: row.phone, ...result };
        classified.push(entry);
        if (result.digits) {
            if (!byDigits.has(result.digits)) byDigits.set(result.digits, []);
            byDigits.get(result.digits).push(entry);
        }
    }
    const collisionGroups = [];
    const collidingIds = new Set();
    for (const group of byDigits.values()) {
        if (group.length < 2 || !group.some(entry => entry.kind === 'convert')) continue;
        const ids = group.map(entry => entry.id).sort((a, b) => a - b);
        collisionGroups.push(ids);
        for (const entry of group) if (entry.kind === 'convert') collidingIds.add(entry.id);
    }
    collisionGroups.sort((a, b) => a[0] - b[0]);
    counts.collisions = collidingIds.size;

    const items = [];
    const junkIds = [];
    for (const entry of classified) {
        if (entry.kind === 'junk') junkIds.push(entry.id);
        if (entry.kind !== 'convert') continue;
        if (skipCollisions && collidingIds.has(entry.id)) continue;
        items.push({ id: entry.id, oldFingerprint: fingerprint(entry.raw), newFingerprint: fingerprint(entry.e164) });
    }
    items.sort((a, b) => a.id - b.id);
    junkIds.sort((a, b) => a - b);
    return {
        table,
        counts: { ...counts, planned: items.length },
        collisionsSkipped: skipCollisions,
        convertIds: items.map(item => item.id),
        junkIds,
        collisionGroups,
        items
    };
}

function buildPhoneBackfillPlan(rowsByTable = {}, {
    businessContext = DEFAULT_BUSINESS,
    convertLeadCollisions = false,
    generatedAt = new Date().toISOString()
} = {}) {
    const tables = {};
    for (const table of TABLES) {
        if (!rowsByTable[table]) continue;
        const skipCollisions = !(table === 'leads' && convertLeadCollisions);
        tables[table] = buildTablePlan(table, rowsByTable[table], { skipCollisions });
    }
    return { version: PLAN_VERSION, kind: PLAN_KIND, businessContext, generatedAt, tables };
}

function formatPhoneBackfillPlan(plan) {
    const lines = [
        'Phone backfill (dry-run, read-only)',
        `Business context: ${plan.businessContext}`
    ];
    for (const table of Object.values(plan.tables)) {
        const c = table.counts;
        lines.push('');
        lines.push(`[${table.table}] scanned=${c.scanned} (archived=${c.archivedScanned}) canonical=${c.canonical} convert=${c.convert} junk=${c.junk} empty=${c.empty}`);
        lines.push(`  planned=${c.planned} collisions=${c.collisions}${table.collisionsSkipped ? ' (skipped)' : ' (converted anyway)'}`);
        lines.push(`  convert ids: ${table.convertIds.join(', ') || '-'}`);
        lines.push(`  junk ids (never changed): ${table.junkIds.join(', ') || '-'}`);
        lines.push(`  collision groups: ${table.collisionGroups.map(group => group.join(' + ')).join('; ') || '-'}`);
    }
    return lines.join('\n');
}

function assertTable(table) {
    if (!TABLES.includes(table)) throw new Error(`Unsupported table: ${table}`);
    return table;
}

async function readPhoneRows(db, table, { businessContext }) {
    assertTable(table);
    const result = await db.query(
        `SELECT id, phone, (archived_at IS NOT NULL) AS archived
         FROM ${table}
         WHERE COALESCE(business_context, 'event_genix') = $1
         ORDER BY id`,
        [businessContext]
    );
    return result.rows;
}

function defaultRollbackPath(now = new Date()) {
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    return path.join(os.homedir(), '.eventgenix', `phone-backfill-rollback-${stamp}.json`);
}

function assertOutsideRepo(file) {
    const resolved = path.resolve(file);
    const relative = path.relative(REPO_ROOT, resolved);
    if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
        throw new Error('The rollback file holds phones and must be written outside the repository');
    }
    return resolved;
}

function validatePlan(plan) {
    if (!plan || plan.version !== PLAN_VERSION || plan.kind !== PLAN_KIND || !plan.tables || typeof plan.tables !== 'object') {
        throw new Error('Unsupported plan file');
    }
    if (!plan.businessContext || typeof plan.businessContext !== 'string') throw new Error('Plan file has no business context');
    for (const [table, entry] of Object.entries(plan.tables)) {
        assertTable(table);
        if (!Array.isArray(entry.items)) throw new Error(`Plan table ${table} has no items`);
    }
    return plan;
}

/**
 * Applies an approved plan. `writeRollback(file, payload)` is injectable for tests.
 */
async function applyPhoneBackfillPlan(db, plan, {
    rollbackPath = defaultRollbackPath(),
    writeRollback = (file, payload) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx' });
    }
} = {}) {
    validatePlan(plan);
    const businessContext = plan.businessContext;
    const summary = { changed: 0, skipped: 0, failed: 0, rollbackFile: rollbackPath, tables: {} };

    // 1. Read the current rows and write the rollback file before any change.
    const current = {};
    const rollback = { version: 1, kind: 'phone-backfill-rollback', businessContext, createdAt: new Date().toISOString(), rows: [] };
    for (const [table, entry] of Object.entries(plan.tables)) {
        const ids = entry.items.map(item => Number(item.id)).filter(id => Number.isSafeInteger(id) && id > 0);
        current[table] = new Map();
        if (!ids.length) continue;
        const result = await db.query(
            `SELECT id, phone FROM ${assertTable(table)}
             WHERE id = ANY($1::int[]) AND COALESCE(business_context, 'event_genix') = $2`,
            [ids, businessContext]
        );
        for (const row of result.rows) {
            current[table].set(Number(row.id), row.phone);
            rollback.rows.push({ table, id: Number(row.id), phone: row.phone });
        }
    }
    writeRollback(rollbackPath, rollback);

    // 2. One statement per row with the drift guard.
    for (const [table, entry] of Object.entries(plan.tables)) {
        const tableSummary = { changed: [], skipped: [], failed: [] };
        summary.tables[table] = tableSummary;
        for (const item of entry.items) {
            const id = Number(item.id);
            const skip = reason => {
                tableSummary.skipped.push({ id, reason });
                summary.skipped += 1;
            };
            if (!current[table].has(id)) { skip('missing'); continue; }
            const oldPhone = current[table].get(id);
            if (fingerprint(oldPhone) !== item.oldFingerprint) { skip('phone_changed'); continue; }
            const next = classifyPhone(oldPhone);
            if (next.kind !== 'convert' || fingerprint(next.e164) !== item.newFingerprint) { skip('no_longer_converts'); continue; }
            try {
                if (!(table === 'leads' && entry.collisionsSkipped === false)) {
                    const collision = await db.query(
                        `SELECT 1 FROM ${table}
                         WHERE id <> $1 AND COALESCE(business_context, 'event_genix') = $2
                           AND ${normalizedPhoneSql('phone')} = $3
                         LIMIT 1`,
                        [id, businessContext, next.digits]
                    );
                    if (collision.rows.length) { skip('collision'); continue; }
                }
                const result = await db.query(
                    `UPDATE ${table} SET phone = $2
                     WHERE id = $1 AND phone = $3 AND COALESCE(business_context, 'event_genix') = $4`,
                    [id, next.e164, oldPhone, businessContext]
                );
                if (result.rowCount === 1) {
                    tableSummary.changed.push(id);
                    summary.changed += 1;
                } else skip('phone_changed');
            } catch (err) {
                tableSummary.failed.push({ id, code: err?.code || 'error' });
                summary.failed += 1;
            }
        }
    }
    return summary;
}

async function main() {
    const options = parseArgs(process.argv);
    for (const table of options.tables) assertTable(table);
    loadEnvFile();
    const { pool } = require('../db');
    try {
        if (options.apply) {
            if (!options.plan) throw new Error('--apply needs --plan <file> from an approved dry-run');
            const plan = validatePlan(JSON.parse(fs.readFileSync(options.plan, 'utf8')));
            const rollbackPath = assertOutsideRepo(options.rollbackOut || defaultRollbackPath());
            const summary = await applyPhoneBackfillPlan(pool, plan, { rollbackPath });
            console.log(JSON.stringify(summary, null, 2));
            if (summary.failed) process.exitCode = 1;
            return;
        }
        const rowsByTable = {};
        for (const table of options.tables) {
            rowsByTable[table] = await readPhoneRows(pool, table, { businessContext: options.business });
        }
        const plan = buildPhoneBackfillPlan(rowsByTable, {
            businessContext: options.business,
            convertLeadCollisions: options.convertLeadCollisions
        });
        if (options.out) fs.writeFileSync(options.out, `${JSON.stringify(plan, null, 2)}\n`);
        if (options.json) {
            // Same data as the plan file: ids, counts and fingerprints only.
            console.log(JSON.stringify(plan, null, 2));
        } else {
            console.log(formatPhoneBackfillPlan(plan));
        }
    } finally {
        await pool.end().catch(() => {});
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err?.message || err);
        process.exitCode = 1;
    });
}

module.exports = {
    applyPhoneBackfillPlan,
    assertOutsideRepo,
    buildPhoneBackfillPlan,
    buildTablePlan,
    classifyPhone,
    fingerprint,
    formatPhoneBackfillPlan,
    parseArgs,
    readPhoneRows,
    validatePlan
};
