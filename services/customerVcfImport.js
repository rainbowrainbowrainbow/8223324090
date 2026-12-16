'use strict';

/**
 * C-03 (Red block VCF-IMPORT): vCard import with a preview.
 *
 * 1. `previewVcfImport` parses the uploaded file and classifies every contact
 *    as create / skip_existing / invalid. It only reads customers.
 * 2. `commitVcfImport` creates only the contacts the user confirmed, in one
 *    transaction, with source «Імпорт» (`import` in the source catalog). It
 *    re-parses the same file (checked by its SHA-256), re-checks every contact
 *    against the database and never updates an existing customer.
 *
 * Matching uses the canonical phone digits (services/phone.js), then the
 * Instagram handle. Archived customers count as existing.
 *
 * The commit endpoint stays off (410) until the owner approves the block and
 * CUSTOMER_VCF_IMPORT_ENABLED is turned on in a release.
 */

const crypto = require('crypto');

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { normalizePhone, normalizedPhoneSql } = require('./phone');

const CUSTOMER_VCF_IMPORT_ENABLED = false;
const VCF_IMPORT_SOURCE = 'import';
const VCF_MAX_BYTES = 2 * 1024 * 1024;
const VCF_MAX_CONTACTS = 2000;
const NAME_MAX_LENGTH = 200;
const INSTAGRAM_MAX_LENGTH = 100;

class VcfImportError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.name = 'VcfImportError';
        this.code = code;
        this.status = status;
    }
}

function vcfFileHash(text) {
    return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function decodeQuotedPrintable(value, charset = 'utf-8') {
    const bytes = [];
    const text = String(value).replace(/=\r?\n/g, '');
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (char === '=' && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
            bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            for (const byte of Buffer.from(char, 'utf8')) bytes.push(byte);
        }
    }
    const buffer = Buffer.from(bytes);
    return /^(utf-?8)?$/i.test(charset) ? buffer.toString('utf8') : buffer.toString('latin1');
}

function unescapeVcfText(value) {
    return String(value)
        .replace(/\\n/gi, ' ')
        .replace(/\\([,;\\])/g, '$1')
        .trim();
}

/**
 * Splits raw text into unfolded content lines. Handles CRLF, RFC 6350 line
 * folding (leading space/tab) and soft line breaks of quoted-printable values.
 */
function unfoldVcfLines(text) {
    const raw = String(text ?? '').replace(/^﻿/, '').split(/\r\n|\r|\n/);
    const lines = [];
    for (const line of raw) {
        if (/^[ \t]/.test(line) && lines.length) {
            lines[lines.length - 1] += line.slice(1);
        } else if (lines.length && /ENCODING=QUOTED-PRINTABLE/i.test(lines[lines.length - 1].split(':')[0])
            && lines[lines.length - 1].endsWith('=')) {
            lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + line;
        } else {
            lines.push(line);
        }
    }
    return lines;
}

function parseContentLine(line) {
    const colon = line.indexOf(':');
    if (colon <= 0) return null;
    const head = line.slice(0, colon);
    const parts = head.split(';');
    const name = parts[0].replace(/^item\d+\./i, '').trim().toUpperCase();
    const params = {};
    const types = [];
    for (const part of parts.slice(1)) {
        const eq = part.indexOf('=');
        if (eq < 0) { types.push(part.trim().toLowerCase()); continue; }
        const key = part.slice(0, eq).trim().toUpperCase();
        const value = part.slice(eq + 1).trim();
        params[key] = value;
        if (key === 'TYPE') types.push(...value.toLowerCase().split(','));
    }
    let value = line.slice(colon + 1);
    if (String(params.ENCODING || '').toUpperCase() === 'QUOTED-PRINTABLE') {
        value = decodeQuotedPrintable(value, params.CHARSET || 'utf-8');
    }
    return { name, params, types, value };
}

function instagramFromValue(value) {
    const text = String(value || '').trim();
    const url = /instagram\.com\/([A-Za-z0-9._]{1,60})/i.exec(text);
    const handle = url ? url[1] : text.replace(/^@+/, '');
    return /^[A-Za-z0-9._]{1,60}$/.test(handle) ? handle.toLowerCase() : '';
}

/**
 * Pure: parses vCard text into contacts `{ index, name, phones, instagram }`.
 * `index` is the 0-based position in the file and is the key the user confirms.
 */
function parseVcf(text) {
    const contacts = [];
    let current = null;
    for (const line of unfoldVcfLines(text)) {
        const trimmed = line.trim();
        if (/^BEGIN:VCARD$/i.test(trimmed)) {
            current = { fn: '', n: '', phones: [], instagram: '' };
            continue;
        }
        if (/^END:VCARD$/i.test(trimmed)) {
            if (current) {
                const name = (current.fn || current.n).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX_LENGTH);
                contacts.push({ index: contacts.length, name, phones: current.phones, instagram: current.instagram });
                if (contacts.length > VCF_MAX_CONTACTS) {
                    throw new VcfImportError('vcf_too_many_contacts', `У файлі понад ${VCF_MAX_CONTACTS} контактів. Розділіть його на частини.`, 413);
                }
            }
            current = null;
            continue;
        }
        if (!current) continue;
        const entry = parseContentLine(line);
        if (!entry) continue;
        if (entry.name === 'FN') current.fn = unescapeVcfText(entry.value);
        else if (entry.name === 'N' && !current.n) {
            const [family = '', given = '', middle = ''] = entry.value.split(';').map(unescapeVcfText);
            current.n = [given, middle, family].filter(Boolean).join(' ');
        } else if (entry.name === 'TEL') {
            const raw = entry.value.replace(/^tel:/i, '').trim();
            if (raw) current.phones.push({ raw, cell: entry.types.includes('cell') || entry.types.includes('mobile') });
        } else if (!current.instagram && (entry.name === 'X-INSTAGRAM'
            || (entry.name === 'X-SOCIALPROFILE' && (entry.types.includes('instagram') || /instagram/i.test(entry.value)))
            || (entry.name === 'URL' && /instagram\.com\//i.test(entry.value)))) {
            current.instagram = instagramFromValue(unescapeVcfText(entry.value)).slice(0, INSTAGRAM_MAX_LENGTH);
        }
    }
    return contacts;
}

/** First valid phone, mobile numbers first. Returns canonical form or null. */
function contactPhone(contact) {
    const ordered = [...contact.phones].sort((a, b) => Number(b.cell) - Number(a.cell));
    for (const phone of ordered) {
        const normalized = normalizePhone(phone.raw);
        if (normalized.valid) return { e164: normalized.e164, digits: normalized.digits };
    }
    return null;
}

/**
 * Pure: classifies parsed contacts against existing customers.
 * `existing` is `[{ id, phone, instagram }]` of the same business.
 */
function classifyVcfContacts(contacts, existing = []) {
    const byPhone = new Map();
    const byInstagram = new Map();
    for (const customer of existing) {
        const digits = normalizePhone(customer.phone).digits;
        if (digits && !byPhone.has(digits)) byPhone.set(digits, Number(customer.id));
        const handle = instagramFromValue(customer.instagram);
        if (handle && !byInstagram.has(handle)) byInstagram.set(handle, Number(customer.id));
    }
    const seenPhones = new Set();
    const seenInstagram = new Set();
    const items = [];
    const counts = { total: contacts.length, create: 0, skip_existing: 0, invalid: 0 };
    for (const contact of contacts) {
        const phone = contactPhone(contact);
        const item = {
            index: contact.index,
            name: contact.name,
            phone: phone?.e164 || null,
            instagram: contact.instagram || null,
            status: 'create',
            reason: null,
            existingCustomerId: null
        };
        if (!contact.name) { item.status = 'invalid'; item.reason = 'no_name'; }
        else if (!phone && !contact.instagram) {
            item.status = 'invalid';
            item.reason = contact.phones.length ? 'invalid_phone' : 'no_contact';
        } else if (phone && byPhone.has(phone.digits)) {
            item.status = 'skip_existing'; item.reason = 'phone'; item.existingCustomerId = byPhone.get(phone.digits);
        } else if (contact.instagram && byInstagram.has(contact.instagram)) {
            item.status = 'skip_existing'; item.reason = 'instagram'; item.existingCustomerId = byInstagram.get(contact.instagram);
        } else if ((phone && seenPhones.has(phone.digits)) || (contact.instagram && seenInstagram.has(contact.instagram))) {
            item.status = 'skip_existing'; item.reason = 'duplicate_in_file';
        }
        if (item.status === 'create') {
            if (phone) seenPhones.add(phone.digits);
            if (contact.instagram) seenInstagram.add(contact.instagram);
        }
        counts[item.status] += 1;
        items.push(item);
    }
    return { counts, items };
}

function vcfTextFromRequest(req) {
    if (req.file?.buffer) {
        if (req.file.buffer.length > VCF_MAX_BYTES) throw new VcfImportError('vcf_too_large', 'Файл завеликий (до 2 МБ).', 413);
        return req.file.buffer.toString('utf8');
    }
    const body = req.body || {};
    if (typeof body.vcfData === 'string' && body.vcfData.trim()) {
        if (Buffer.byteLength(body.vcfData, 'utf8') > VCF_MAX_BYTES) throw new VcfImportError('vcf_too_large', 'Файл завеликий (до 2 МБ).', 413);
        return body.vcfData;
    }
    throw new VcfImportError('vcf_file_required', 'Оберіть файл .vcf.');
}

function parseVcfForImport(text) {
    if (!/BEGIN:VCARD/i.test(String(text || ''))) throw new VcfImportError('vcf_invalid', 'Це не файл vCard (.vcf).');
    const contacts = parseVcf(text);
    if (!contacts.length) throw new VcfImportError('vcf_empty', 'У файлі немає контактів.');
    return contacts;
}

async function readExistingCustomers(queryable, businessContext, contacts) {
    const digits = [];
    const handles = [];
    for (const contact of contacts) {
        const phone = contactPhone(contact);
        if (phone) digits.push(phone.digits);
        if (contact.instagram) handles.push(contact.instagram);
    }
    if (!digits.length && !handles.length) return [];
    const result = await queryable.query(
        `SELECT id, phone, instagram
         FROM customers
         WHERE COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $1
           AND (${normalizedPhoneSql('phone')} = ANY($2::text[])
             OR LOWER(regexp_replace(COALESCE(instagram, ''), '^@+', '')) = ANY($3::text[]))
         ORDER BY id`,
        [businessContext, [...new Set(digits)], [...new Set(handles)]]
    );
    return result.rows;
}

/** Read-only preview. */
async function previewVcfImport(queryable, { text, businessContext }) {
    const contacts = parseVcfForImport(text);
    const existing = await readExistingCustomers(queryable, businessContext, contacts);
    const { counts, items } = classifyVcfContacts(contacts, existing);
    return { fileHash: vcfFileHash(text), businessContext, counts, items, changesPerformed: false };
}

function parseSelectedIndexes(value) {
    let list = value;
    if (typeof list === 'string') {
        try { list = JSON.parse(list); } catch { list = null; }
    }
    if (!Array.isArray(list) || !list.length || list.length > VCF_MAX_CONTACTS) {
        throw new VcfImportError('vcf_selection_required', 'Позначте контакти для імпорту.');
    }
    const indexes = new Set();
    for (const raw of list) {
        const index = Number(raw);
        if (!Number.isSafeInteger(index) || index < 0) throw new VcfImportError('vcf_selection_invalid', 'Некоректний вибір контактів.');
        indexes.add(index);
    }
    return indexes;
}

/**
 * Creates the confirmed contacts in one transaction. Contacts that now match
 * an existing customer (or another created contact) are skipped, never merged.
 */
async function commitVcfImport(pool, { text, businessContext, selected, fileHash }) {
    if (!fileHash || fileHash !== vcfFileHash(text)) {
        throw new VcfImportError('vcf_preview_stale', 'Файл змінився після перегляду. Відкрийте перегляд ще раз.', 409);
    }
    const indexes = parseSelectedIndexes(selected);
    const contacts = parseVcfForImport(text);
    if ([...indexes].some(index => index >= contacts.length)) {
        throw new VcfImportError('vcf_selection_invalid', 'Некоректний вибір контактів.');
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '30s'");
        // One import per business at a time, so two uploads cannot both create the same contact.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`customer_vcf_import:${businessContext}`]);
        const existing = await readExistingCustomers(client, businessContext, contacts);
        const { items } = classifyVcfContacts(contacts, existing);
        const created = [];
        const skipped = [];
        for (const item of items) {
            if (!indexes.has(item.index)) continue;
            if (item.status !== 'create') {
                skipped.push({ index: item.index, status: item.status, reason: item.reason });
                continue;
            }
            const result = await client.query(
                `INSERT INTO customers (business_context, name, phone, instagram, source)
                 VALUES ($1, $2, $3, $4, $5)
                 RETURNING id`,
                [businessContext, item.name, item.phone, item.instagram, VCF_IMPORT_SOURCE]
            );
            created.push({ index: item.index, id: result.rows[0].id });
        }
        await client.query('COMMIT');
        return { created: created.length, skipped: skipped.length, createdIds: created.map(row => row.id), createdItems: created, skippedItems: skipped };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

function isVcfImportEnabled() {
    return CUSTOMER_VCF_IMPORT_ENABLED;
}

module.exports = {
    CUSTOMER_VCF_IMPORT_ENABLED,
    VCF_IMPORT_SOURCE,
    VCF_MAX_BYTES,
    VcfImportError,
    classifyVcfContacts,
    commitVcfImport,
    isVcfImportEnabled,
    parseSelectedIndexes,
    parseVcf,
    previewVcfImport,
    vcfFileHash,
    vcfTextFromRequest
};
