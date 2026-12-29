'use strict';

const { pool: defaultPool } = require('../db');
const {
    DEFAULT_BUSINESS_CONTEXT,
    normalizeBusinessContext
} = require('./businessContext');
const { kyivDate } = require('./birthdayDates');

const MAX_CHILDREN_PER_CUSTOMER = 50;
const CHILD_SOURCE_KIND_MAX = 64;
const CHILD_NAME_MAX = 200;
const CHILD_NOTE_MAX = 1000;
const CHILD_DIETARY_TAG_MAX = 40;
const CHILD_DIETARY_TAGS_MAX = 20;
const CHILD_DIETARY_TAG_ALIASES = Object.freeze(new Map([
    ['allergy', 'other'],
    ['allergies', 'other'],
    ['arachis', 'peanuts'],
    ['bez_gluten', 'gluten'],
    ['bez_glutenu', 'gluten'],
    ['bez_gorihiv', 'nuts'],
    ['bez_laktozy', 'lactose'],
    ['bez_moloka', 'dairy'],
    ['bez_yayets', 'eggs'],
    ['dairy_free', 'dairy'],
    ['egg', 'eggs'],
    ['gluten_free', 'gluten'],
    ['gorihi', 'nuts'],
    ['lactose_free', 'lactose'],
    ['milk', 'dairy'],
    ['no_gluten', 'gluten'],
    ['no_lactose', 'lactose'],
    ['no_milk', 'dairy'],
    ['no_nuts', 'nuts'],
    ['peanut', 'peanuts'],
    ['sugar_free', 'sugar'],
    ['yaytsya', 'eggs']
]));
const LEGACY_CHILD_FIELD_POLICY = Object.freeze({
    canonicalTruth: 'customer_children',
    legacyFields: Object.freeze(['customers.child_name', 'customers.child_birthday']),
    mode: 'compatibility_snapshot_only',
    allowedWriters: Object.freeze({
        customerApi: 'routes/customers.js may write legacy snapshots only while calling replaceCustomerChildren in the same customer transaction.',
        leadSync: 'routes/leads.js may write child_name as a lead-owned snapshot only after syncing all lead celebrants to customer_children.',
        bookingCreate: 'routes/bookings.js may write legacy fields only when creating a new customer from a booking payload.',
        maysternyaWebhookCreate: 'services/maysternyaBookingWebhook.js may write legacy fields only when creating a new Maysternya customer.',
        customerMerge: 'routes/customers.js merge may fill empty legacy snapshot fields from the duplicate customer while moving customer_children rows.'
    }),
    rules: Object.freeze([
        'customer_children is the canonical multi-child truth.',
        'customers.child_name and customers.child_birthday are compatibility snapshots, not independent truth.',
        'New flows must not overwrite multiple canonical children with one legacy child.',
        'Birthday must be explicit YYYY-MM-DD; never infer birthday from age text or age_snapshot.'
    ])
});
const CUSTOMER_CHILD_DISPLAY_POLICY = Object.freeze({
    storageTruth: 'customer_children',
    surfaces: Object.freeze({
        legacyChildName: 'first_child_snapshot',
        legacyChildBirthday: 'first_explicit_birthday_snapshot',
        bulkMessageChildName: 'joined_compact_names',
        bulkMessageChildBirthday: 'joined_compact_birthdays',
        birthdayReminders: 'one_row_per_child_birthday',
        bookingCustomerBlock: 'joined_compact_names',
        banquetSummary: 'full_children_list_with_single_child_compat_celebrant',
        vcardNote: 'joined_compact_names_and_birthdays',
        vcardBday: 'first_explicit_birthday_only'
    }),
    labels: Object.freeze({
        childName: 'Діти',
        childBirthday: 'ДН дітей',
        singleCelebrant: 'Іменинник',
        multipleCelebrants: 'Діти клієнта'
    })
});

class CustomerChildrenError extends Error {
    constructor(message, { status = 400, code = 'CUSTOMER_CHILDREN_ERROR', details = null } = {}) {
        super(message);
        this.name = 'CustomerChildrenError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

function cleanText(value, maxLength = 500) {
    if (value === undefined || value === null) return null;
    const text = String(value).trim();
    return text ? text.slice(0, maxLength) : null;
}

function normalizeDietaryTagValue(value, index = 0, options = {}) {
    const raw = typeof value === 'object' && value !== null
        ? value.tag ?? value.key ?? value.id ?? value.value ?? value.name
        : value;
    const text = cleanText(raw, CHILD_DIETARY_TAG_MAX * 2);
    if (!text) return null;

    const normalized = text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/^#+/, '')
        .replace(/\+/g, '_plus_')
        .replace(/&/g, '_and_')
        .replace(/[\s./]+/g, '_')
        .replace(/[^a-z0-9_:-]/g, '')
        .replace(/_+/g, '_')
        .replace(/^[_:-]+|[_:-]+$/g, '')
        .slice(0, CHILD_DIETARY_TAG_MAX);

    const tag = CHILD_DIETARY_TAG_ALIASES.get(normalized) || normalized;
    if (/^[a-z0-9][a-z0-9_:-]{0,39}$/.test(tag)) return tag;

    if (options.strict === false) return null;
    throw new CustomerChildrenError(`children[${index}].dietaryTags contains an invalid tag`, {
        code: 'VALIDATION_CHILD_DIETARY_TAG_INVALID',
        details: { field: `children[${index}].dietaryTags`, index }
    });
}

function parseDietaryTagList(value) {
    if (value === undefined || value === null || value === '') return [];
    if (Array.isArray(value)) return value;
    if (typeof value === 'object') return [value];
    const text = String(value).trim();
    if (!text) return [];
    if (/^\s*\[/.test(text)) {
        try {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed)) return parsed;
        } catch {
            // Fall back to delimiter parsing below.
        }
    }
    return text.split(/[,;\n|]+/);
}

function normalizeDietaryTags(value, index = 0, options = {}) {
    const tags = [];
    for (const item of parseDietaryTagList(value)) {
        const tag = normalizeDietaryTagValue(item, index, options);
        if (!tag || tags.includes(tag)) continue;
        tags.push(tag);
        if (tags.length > CHILD_DIETARY_TAGS_MAX) {
            if (options.strict === false) return tags.slice(0, CHILD_DIETARY_TAGS_MAX);
            throw new CustomerChildrenError(`children[${index}].dietaryTags can contain at most ${CHILD_DIETARY_TAGS_MAX} tags`, {
                code: 'VALIDATION_CHILD_DIETARY_TAGS_TOO_MANY',
                details: { field: `children[${index}].dietaryTags`, index, max: CHILD_DIETARY_TAGS_MAX }
            });
        }
    }
    return tags;
}

function firstProvidedValue(...values) {
    for (const value of values) {
        if (value !== undefined) return value;
    }
    return undefined;
}

function customerChildHasData(child = {}) {
    const ageSnapshot = child.ageSnapshot ?? child.age_snapshot ?? null;
    const dietaryTags = child.dietaryTags ?? child.dietary_tags;
    const dietaryNote = child.dietaryNote ?? child.dietary_note;
    return Boolean(
        child.name
        || child.birthday
        || ageSnapshot !== null
        || child.note
        || (Array.isArray(dietaryTags) && dietaryTags.length)
        || dietaryNote
    );
}

function dateOnlyFromRow(value) {
    if (!value) return null;
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        // pg parses DATE at local midnight; preserve its civil date, not UTC.
        const year = String(value.getFullYear()).padStart(4, '0');
        const month = String(value.getMonth() + 1).padStart(2, '0');
        const day = String(value.getDate()).padStart(2, '0');
        return year + '-' + month + '-' + day;
    }
    const text = String(value).trim();
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
}

function validateChildBirthday(value, field = 'birthday') {
    if (value === undefined || value === null || value === '') return null;
    const text = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        throw new CustomerChildrenError(`${field} must be YYYY-MM-DD`, {
            code: 'VALIDATION_BIRTHDAY_INVALID',
            details: { field }
        });
    }

    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
        date.getUTCFullYear() !== year
        || date.getUTCMonth() !== month - 1
        || date.getUTCDate() !== day
    ) {
        throw new CustomerChildrenError(`${field} must be a valid calendar date`, {
            code: 'VALIDATION_BIRTHDAY_INVALID',
            details: { field }
        });
    }
    return text;
}

/**
 * NEW-DOB: a new birthday cannot be later than today in Kyiv. A bad date that is
 * already stored stays until someone corrects it, so it never blocks other edits.
 */
async function assertNoNewFutureBirthday(children, { customerId = null, businessContext = DEFAULT_BUSINESS_CONTEXT, client = null } = {}) {
    const today = kyivDate();
    const future = (children || []).filter(child => dateOnlyFromRow(child?.birthday) > today);
    if (!future.length) return;
    if (customerId && client) {
        const ctx = normalizeBusinessContext(businessContext);
        const rows = await listCustomerChildren(customerId, ctx, { client, lock: true });
        if (rows.length) {
            // Match by the same persistent id used by applyCustomerChildrenEdit.
            // A second occurrence of that id can fall through to INSERT, even if
            // the first occurrence cleared or corrected its date.
            const preserved = future.every(child => {
                const id = positiveIntegerOrNull(child.id);
                return id && (typeof child.id === 'number' || typeof child.id === 'string' && /^\d+$/.test(child.id))
                    && children.filter(item => positiveIntegerOrNull(item.id) === id).length === 1
                    && rows.some(row => !row.superseded && Number(row.id) === id && row.birthday === child.birthday);
            });
            if (preserved) return;
        } else if (future.length === 1 && future[0].id == null) {
            // A snapshot has no child id. It represents one named child only
            // when there is no canonical history, never an extra allowance.
            const legacy = await client.query(
                `SELECT child_birthday, child_name
                 FROM customers
                 WHERE id = $1
                   AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
                 FOR UPDATE`,
                [customerId, ctx]
            );
            const row = legacy.rows[0];
            if (row && dateOnlyFromRow(row.child_birthday) === future[0].birthday
                && customerChildNameKey({ name: row.child_name }) === customerChildNameKey(future[0])) return;
        }
    }
    throw new CustomerChildrenError('Дата народження не може бути в майбутньому', {
        code: 'VALIDATION_BIRTHDAY_FUTURE',
        details: { field: 'birthday' }
    });
}

function normalizeAgeSnapshot(value, field = 'ageSnapshot') {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 120) {
        throw new CustomerChildrenError(`${field} must be an integer between 0 and 120`, {
            code: 'VALIDATION_AGE_INVALID',
            details: { field }
        });
    }
    return parsed;
}

function jsonObject(value, fallback = {}) {
    if (!value) return fallback;
    if (typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value !== 'string') return fallback;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
    } catch {
        return fallback;
    }
}

function normalizeChildInput(input = {}, index = 0, options = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new CustomerChildrenError('child must be an object', {
            code: 'VALIDATION_CHILD_INVALID',
            details: { index }
        });
    }

    const name = cleanText(input.name ?? input.childName ?? input.child_name, CHILD_NAME_MAX);
    const birthday = validateChildBirthday(
        input.birthday ?? input.birthDate ?? input.birth_date ?? input.childBirthday ?? input.child_birthday,
        `children[${index}].birthday`
    );
    const ageSnapshot = normalizeAgeSnapshot(
        input.ageSnapshot ?? input.age_snapshot ?? input.age ?? input.childAge ?? input.child_age,
        `children[${index}].ageSnapshot`
    );
    const note = cleanText(input.note ?? input.notes, CHILD_NOTE_MAX);
    const dietaryTags = normalizeDietaryTags(firstProvidedValue(
        input.dietaryTags,
        input.dietary_tags,
        input.dietaryTag,
        input.dietary_tag,
        input.allergyTags,
        input.allergy_tags,
        input.allergens,
        input.allergies
    ), index);
    const dietaryNote = cleanText(firstProvidedValue(
        input.dietaryNote,
        input.dietary_note,
        input.dietaryNotes,
        input.dietary_notes,
        input.foodNote,
        input.food_note,
        input.allergyNote,
        input.allergy_note
    ), CHILD_NOTE_MAX);

    if (!customerChildHasData({ name, birthday, ageSnapshot, note, dietaryTags, dietaryNote })) return null;
    if (options.requireName && !name) {
        throw new CustomerChildrenError(`children[${index}].name is required`, {
            code: 'VALIDATION_CHILD_NAME_REQUIRED',
            details: { field: `children[${index}].name`, index }
        });
    }
    return { name, birthday, ageSnapshot, note, dietaryTags, dietaryNote };
}

function isCustomerChildrenStorageMissing(err) {
    const message = String(err?.message || '');
    return ['42P01', '42703'].includes(String(err?.code || ''))
        || (/customer_children/i.test(message) && /(does not exist|undefined|column)/i.test(message));
}

function queryable(options = {}) {
    return options.client || options.db || options.pool || defaultPool;
}

function positiveIntegerOrNull(value) {
    if (value === undefined || value === null || value === '') return null;
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isExistingTransactionClient(value) {
    return Boolean(value && typeof value.query === 'function' && typeof value.release === 'function');
}

async function withTransaction(options, callback) {
    if (options.client && typeof options.client.query === 'function') {
        return callback(options.client);
    }

    if (options.reuseClient === true && options.db && typeof options.db.query === 'function') {
        return callback(options.db);
    }

    if (isExistingTransactionClient(options.db) || isExistingTransactionClient(options.pool)) {
        return callback(options.db || options.pool);
    }

    if (options.db && typeof options.db.query === 'function' && typeof options.db.connect !== 'function') {
        return callback(options.db);
    }

    const pool = options.pool || options.db || defaultPool;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

function mapCustomerChildRow(row = {}) {
    const sourcePayload = jsonObject(row.source_payload ?? row.sourcePayload);
    const manualReview = jsonObject(sourcePayload.manual_review ?? sourcePayload.manualReview, null);
    const dietaryTags = normalizeDietaryTags(row.dietary_tags ?? row.dietaryTags, 0, { strict: false });
    const superseded = manualReview?.superseded === true || manualReview?.status === 'superseded';
    const needsReview = sourcePayload.needs_review === true
        || sourcePayload.needsReview === true
        || manualReview?.needs_review === true
        || manualReview?.needsReview === true
        || sourcePayload.age_snapshot_from_name === true
        || sourcePayload.birthday_rejected === true;
    return {
        id: row.id ?? null,
        businessContext: row.business_context || row.businessContext || DEFAULT_BUSINESS_CONTEXT,
        customerId: row.customer_id ?? row.customerId ?? null,
        leadId: row.lead_id ?? row.leadId ?? null,
        bookingId: row.booking_id ?? row.bookingId ?? null,
        name: row.name || null,
        birthday: dateOnlyFromRow(row.birthday),
        ageSnapshot: row.age_snapshot ?? row.ageSnapshot ?? null,
        note: row.note || null,
        dietaryTags,
        dietaryNote: cleanText(row.dietary_note ?? row.dietaryNote, CHILD_NOTE_MAX),
        sourceKind: row.source_kind || row.sourceKind || 'unknown',
        sourcePayload,
        manualReview,
        needsReview,
        superseded,
        sortOrder: row.sort_order ?? row.sortOrder ?? 0,
        createdAt: row.created_at || row.createdAt || null,
        updatedAt: row.updated_at || row.updatedAt || null
    };
}

async function listCustomerChildren(customerId, businessContext = DEFAULT_BUSINESS_CONTEXT, options = {}) {
    const id = Number(customerId);
    if (!Number.isInteger(id) || id <= 0) {
        throw new CustomerChildrenError('customerId must be a positive integer', {
            code: 'VALIDATION_CUSTOMER_ID_INVALID',
            details: { field: 'customerId' }
        });
    }

    const ctx = normalizeBusinessContext(businessContext);
    try {
        return await selectCustomerChildren(queryable(options), id, ctx, { lock: options.lock });
    } catch (err) {
        if (isCustomerChildrenStorageMissing(err)) return [];
        throw err;
    }
}

async function selectCustomerChildren(db, id, ctx, { lock = false } = {}) {
    const result = await db.query(
        `SELECT id, business_context, customer_id, lead_id, booking_id, name, birthday,
                age_snapshot, note, source_kind, source_payload, sort_order,
                dietary_tags, dietary_note, created_at, updated_at
         FROM customer_children
         WHERE customer_id = $1
           AND business_context = $2
         ORDER BY sort_order ASC, id ASC${lock ? ' FOR UPDATE' : ''}`,
        [id, ctx]
    );
    return (result.rows || []).map(mapCustomerChildRow);
}

function customerChildContentKey(child = {}) {
    return JSON.stringify([
        cleanText(child.name, CHILD_NAME_MAX) || null,
        dateOnlyFromRow(child.birthday) || null,
        child.ageSnapshot === null || child.ageSnapshot === undefined || child.ageSnapshot === '' ? null : Number(child.ageSnapshot),
        cleanText(child.note, CHILD_NOTE_MAX) || null,
        [...(child.dietaryTags || [])].sort(),
        cleanText(child.dietaryNote, CHILD_NOTE_MAX) || null
    ]);
}

function customerChildNameKey(child = {}) {
    return String(child.name || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('uk-UA');
}

async function deleteCardChildren(client, { id, ctx, rows }) {
    try {
        await client.query(
            `DELETE FROM customer_children
             WHERE customer_id = $1
               AND business_context = $2
               AND id = ANY($3::bigint[])`,
            [id, ctx, rows.map(row => row.id)]
        );
    } catch (err) {
        if (String(err?.code || '') !== '23503') throw err;
        // Education history points at the child. Say which child instead of failing blindly.
        const blockedId = /\(id\)=\((\d+)\)/.exec(String(err.detail || ''))?.[1];
        const name = rows.find(row => String(row.id) === blockedId)?.name;
        throw new CustomerChildrenError(
            `${name ? `Дитину «${name}»` : 'Дитину'} не можна прибрати з картки: вона є в навчальній групі або журналі відвідування. `
            + 'Зміни не збережено.',
            { status: 409, code: 'CUSTOMER_CHILD_IN_USE', details: { childId: blockedId ? Number(blockedId) : null } }
        );
    }
}

/**
 * A child removed on the card must not come back with the next save of its lead,
 * so keep what identifies it: what the lead said and what the card said.
 */
async function rememberCardRemovals(client, { id, ctx, rows }) {
    const removalIds = [];
    for (const row of rows) {
        const leadId = positiveIntegerOrNull(row.leadId);
        const edited = isEditedSourceRow(row, 'lead_celebrant', leadId);
        if (!leadId || (row.sourceKind !== 'lead_celebrant' && !edited)) continue;
        const cardChild = sourceChildSnapshot(row);
        const saved = await client.query(
            `INSERT INTO customer_child_removals (business_context, customer_id, lead_id, source_child, card_child)
             VALUES ($1, $2, $3, $4::jsonb, $5::jsonb)
             RETURNING id`,
            [ctx, id, leadId, JSON.stringify((edited && editedRowSource(row)) || cardChild), JSON.stringify(cardChild)]
        );
        removalIds.push(saved.rows?.[0]?.id ?? null);
    }
    return removalIds;
}

/**
 * Splits off the children of a lead that were removed on the card. A removal is
 * forgotten once the lead no longer lists the child, so adding the child to the
 * lead again later works. In doubt the child is shown.
 */
async function removedOnCardIndexes(client, { id, ctx, leadId, children, matches }) {
    const { rows } = await client.query(
        `SELECT id, source_child, card_child
         FROM customer_child_removals
         WHERE customer_id = $1
           AND business_context = $2
           AND lead_id = $3
         ORDER BY id`,
        [id, ctx, leadId]
    );
    const hidden = new Set();
    const stale = [];
    for (const row of rows || []) {
        const known = [jsonObject(row.source_child, {}), jsonObject(row.card_child, {})];
        const listed = children.map((child, index) => index)
            .filter(index => known.some(removed => isSameRemovedChild(children[index], removed)));
        const target = listed.find(index => !matches[index] && !hidden.has(index));
        if (target !== undefined) hidden.add(target);
        else if (!listed.length) stale.push(row.id);
    }
    if (stale.length) {
        await client.query(
            `DELETE FROM customer_child_removals
             WHERE customer_id = $1
               AND business_context = $2
               AND id = ANY($3::bigint[])`,
            [id, ctx, stale]
        );
    }
    return hidden;
}

function isSameRemovedChild(child, removed) {
    const [name, removedName] = [childIdentityName(child), childIdentityName(removed)];
    const [birthday, removedBirthday] = [dateOnlyFromRow(child.birthday), dateOnlyFromRow(removed.birthday)];
    if (!name && !birthday) {
        return !removedName && !removedBirthday
            && (child.ageSnapshot ?? null) === (removed.ageSnapshot ?? null)
            && (child.note || null) === (removed.note || null);
    }
    if (birthday && removedBirthday && birthday !== removedBirthday) return false;
    return name === removedName;
}

/**
 * Applies the edited list to the rows the form showed: unchanged rows stay as they
 * are, edited rows keep their id and lead/booking link, and review history
 * (superseded rows) is never touched.
 */
async function applyCustomerChildrenEdit(client, { id, ctx, children, sourceKind, payloadFor }) {
    const rows = await listCustomerChildren(id, ctx, { client });
    const free = rows.filter(row => !row.superseded && customerChildHasData(row));
    const matches = new Array(children.length).fill(null);
    const take = (index, predicate) => {
        const position = free.findIndex(predicate);
        if (position >= 0) [matches[index]] = free.splice(position, 1);
    };
    const passes = [
        child => row => child.id !== null && Number(row.id) === child.id,
        child => row => customerChildContentKey(row) === customerChildContentKey(child),
        child => row => Boolean(customerChildNameKey(child)) && customerChildNameKey(row) === customerChildNameKey(child)
    ];
    for (const pass of passes) {
        children.forEach((child, index) => { if (!matches[index]) take(index, pass(child)); });
    }

    if (free.length) {
        await deleteCardChildren(client, { id, ctx, rows: free });
        await rememberCardRemovals(client, { id, ctx, rows: free });
    }

    const kept = rows.filter(row => !free.includes(row));
    let nextSortOrder = kept.reduce((max, row) => Math.max(max, Number(row.sortOrder) || 0), -1) + 1;
    for (const [index, child] of children.entries()) {
        const row = matches[index];
        if (row && customerChildContentKey(row) === customerChildContentKey(child)) continue;
        if (row) {
            const provenance = row.sourceKind === sourceKind
                ? { previous_source_kind: row.sourcePayload.previous_source_kind, previous_source_payload: reviewedSourcePayload(row) }
                : { previous_source_kind: row.sourceKind, previous_source_payload: row.sourcePayload };
            await client.query(
                `UPDATE customer_children
                 SET name = $4, birthday = $5, age_snapshot = $6, note = $7,
                     source_kind = $8, source_payload = $9::jsonb,
                     dietary_tags = $10::text[], dietary_note = $11, updated_at = NOW()
                 WHERE id = $1
                   AND customer_id = $2
                   AND business_context = $3`,
                [
                    row.id, id, ctx,
                    child.name, child.birthday, child.ageSnapshot, child.note,
                    sourceKind, JSON.stringify({ ...payloadFor(index), ...provenance }),
                    child.dietaryTags, child.dietaryNote
                ]
            );
            continue;
        }
        await insertCustomerChild(client, {
            id, ctx, child, sourceKind, payload: payloadFor(index), sortOrder: nextSortOrder
        });
        nextSortOrder += 1;
    }
}

/** A person has seen that the source dropped this child, so the mark must not return. */
function reviewedSourcePayload(row) {
    const previous = row.sourcePayload.previous_source_payload;
    return row.sourcePayload.missing_in_source ? { ...jsonObject(previous, {}), missing_in_source: true } : previous;
}

const SOURCE_FIELDS = Object.freeze(['name', 'birthday', 'ageSnapshot', 'note']);

function sourceChildSnapshot(child = {}) {
    return {
        name: cleanText(child.name, CHILD_NAME_MAX) || null,
        birthday: dateOnlyFromRow(child.birthday) || null,
        ageSnapshot: positiveIntegerOrNull(child.ageSnapshot) ?? (child.ageSnapshot === 0 ? 0 : null),
        note: cleanText(child.note, CHILD_NOTE_MAX) || null
    };
}

/**
 * What the source said about a child whose row was later edited on the customer
 * card. Rows synced before `source_child` existed only have the raw lead payload.
 */
function editedRowSource(row) {
    const payload = jsonObject(row.sourcePayload.previous_source_payload, {});
    if (payload.source_child) return payload.source_child;
    const celebrants = payload.celebrant ? [payload.celebrant] : (Array.isArray(payload.lead_celebrants) ? payload.lead_celebrants : []);
    const known = celebrants
        .filter(item => item && typeof item === 'object')
        .map(item => sourceChildSnapshot({
            name: item.name ?? item.childName ?? item.child_name,
            birthday: item.birthday ?? item.birthDate ?? item.birth_date,
            ageSnapshot: item.age ?? item.childAge ?? item.child_age,
            note: item.notes ?? item.note
        }))
        .filter(item => SOURCE_FIELDS.some(field => item[field] !== null));
    if (known.length) return known[payload.celebrant ? 0 : Number(payload.input_index) || 0] || null;
    return payload.child_age ? sourceChildSnapshot({ ageSnapshot: payload.child_age }) : null;
}

/**
 * The same name written differently: letter case, spaces, apostrophes, word order.
 * Anything else is another name. Never guess at typos or short forms here: with an
 * equal birthday the other name may belong to a twin.
 */
function childIdentityName(child = {}) {
    return customerChildNameKey(child).normalize('NFC')
        .replace(/['’‘ʼʹ`´"]/g, '')
        .split(' ').filter(Boolean).sort().join(' ');
}

/**
 * Pairs children of a source with the rows that already hold them, so a child
 * keeps its id. `edited` rows came from the same source but were changed on the
 * customer card: they are recognised by what the source said or by what the card
 * says now. Anything ambiguous stays unpaired: a new row is safer than handing one
 * child the allergies, group or history of another.
 */
function matchSourceChildren(rows, edited, children) {
    const matches = new Array(children.length).fill(null);
    const nameKey = childIdentityName;
    const birthdayKey = child => dateOnlyFromRow(child.birthday);
    const isBlank = child => !nameKey(child) && !birthdayKey(child);
    const identityKey = child => (isBlank(child) ? null : JSON.stringify([nameKey(child), birthdayKey(child)]));
    const views = new Map([
        ...rows.map(row => [row, [row]]),
        ...edited.map(row => [row, [editedRowSource(row) || row, row]])
    ]);
    // Same child kept twice by an older version: either row stands for it.
    const isDuplicate = (a, b) => views.get(a).some(x => views.get(b).some(y => identityKey(x) && identityKey(x) === identityKey(y)));
    let free = [...rows, ...edited];
    let left = children.map((child, index) => index);

    // Rows equal for the key are the same child, so their order decides.
    const pairInOrder = fits => {
        for (const index of left) {
            matches[index] = free.find(row => fits(children[index], row)) || null;
            free = free.filter(row => row !== matches[index]);
        }
        free = free.filter(row => !edited.includes(row) || !left.some(index => matches[index] && fits(children[index], row)));
        left = left.filter(index => !matches[index]);
    };
    // `fits` decides for one row, so every candidate counts towards ambiguity.
    const pair = fits => {
        const options = left.map(index => ({ index, found: free.filter(row => fits(children[index], row)) }));
        const paired = options.filter(({ index, found }) => found.length
            && found.every(row => row === found[0] || isDuplicate(row, found[0]))
            && !options.some(other => other.index !== index && other.found.some(row => found.includes(row))));
        for (const { index, found } of paired) [matches[index]] = found;
        const used = paired.flatMap(({ found }) => found);
        free = free.filter(row => !used.includes(row));
        left = left.filter(index => !matches[index]);
    };
    const same = keyOf => (child, row) => Boolean(keyOf(child)) && views.get(row).some(view => keyOf(view) === keyOf(child));
    const namesAgree = (child, row) => {
        const known = views.get(row).map(nameKey).filter(Boolean);
        return !nameKey(child) || !known.length || known.includes(nameKey(child));
    };

    pairInOrder(same(child => (nameKey(child) && birthdayKey(child) ? identityKey(child) : null)));
    pair(same(nameKey));
    // An equal birthday alone may be a twin, so it only helps when a name is missing.
    pair((child, row) => same(birthdayKey)(child, row) && namesAgree(child, row));

    pairInOrder(same(child => (isBlank(child) ? JSON.stringify([child.ageSnapshot ?? null, child.note || null]) : null)));

    // A row the source left without a name or birthday can only be the single
    // child left over, unless the card or the age already says it is someone else.
    if (left.length === 1 && free.length === 1 && isBlank(views.get(free[0])[0])) {
        const [row, child] = [free[0], children[left[0]]];
        const conflicts = keyOf => Boolean(keyOf(row) && keyOf(child) && keyOf(row) !== keyOf(child));
        const agesApart = row.ageSnapshot !== null && child.ageSnapshot !== null
            && Math.abs(Number(row.ageSnapshot) - Number(child.ageSnapshot)) > 1;
        if (!conflicts(nameKey) && !conflicts(birthdayKey) && !agesApart) matches[left[0]] = row;
    }
    return { matches, unmatched: free.filter(row => !matches.includes(row)) };
}

/**
 * Brings the rows of one source (one lead, or the legacy customer fields) in line
 * with that source. Known children are updated in place and keep their id. A row
 * edited on the customer card keeps the edited fields; the source may still change
 * the others, and a child removed on the card stays removed. Only synced rows whose
 * child is gone from the source are deleted. A child with data of its own (allergy,
 * booking, card edits, education group or attendance) stays and is marked for manual
 * review, because the lead may only have renamed it.
 */
async function syncSourceChildren(client, { id, ctx, sourceKind, sourceLeadId, sourceBookingId, sortOrderBase, children, payloadFor }) {
    // Unlike listCustomerChildren this reports missing storage: callers recover with
    // a savepoint, because the failed query has already aborted the transaction.
    const load = async () => {
        const all = await selectCustomerChildren(client, id, ctx, { lock: true });
        const rows = all.filter(row => row.sourceKind === sourceKind && (!sourceLeadId || Number(row.leadId) === sourceLeadId));
        const edited = all.filter(row => isEditedSourceRow(row, sourceKind, sourceLeadId));
        return { all, rows, edited, ...matchSourceChildren(rows, edited, children) };
    };
    let state = await load();
    const outdated = copiesWithNews(state, { sourceKind, sourceLeadId, children });
    if (outdated.length && await showHiddenCopies(client, { id, ctx, rows: outdated, listedOnly: true })) state = await load();
    const { all, rows, edited, matches, unmatched } = state;
    const removed = sourceLeadId && sourceKind === 'lead_celebrant'
        ? await removedOnCardIndexes(client, { id, ctx, leadId: sourceLeadId, children, matches })
        : new Set();
    // Clearing the legacy card fields is a person removing the child; a lead or
    // another child in those fields is not.
    const ownDataStays = Boolean(sourceLeadId) || children.length > 0;
    const keptIds = rows
        .filter(row => matches.includes(row) || (ownDataStays && hasOwnChildData(row)))
        .map(row => row.id);

    const params = [id, ctx, sourceKind];
    const leadFilter = sourceLeadId ? `AND lead_id = $${params.push(sourceLeadId)}` : '';
    const keptFilter = keptIds.length ? `AND id <> ALL($${params.push(keptIds)}::bigint[])` : '';
    const historyFilter = keptIds.length < rows.length
        ? `AND NOT EXISTS (SELECT 1 FROM education_group_members m WHERE m.child_id = customer_children.id)
           AND NOT EXISTS (SELECT 1 FROM education_attendance a WHERE a.child_id = customer_children.id)`
        : '';
    await client.query(
        `DELETE FROM customer_children
         WHERE customer_id = $1
           AND business_context = $2
           AND source_kind = $3
           ${leadFilter}
           ${keptFilter}
           ${historyFilter}`,
        params
    );
    const dropped = [
        ...rows.filter(row => !matches.includes(row)),
        ...unmatched.filter(row => edited.includes(row))
    ];
    for (const row of dropped) await markForReview(client, { id, ctx, row, sourceLeadId });

    for (const [index, child] of children.entries()) {
        if (removed.has(index)) continue;
        const row = matches[index];
        const payload = { ...payloadFor(index), source_child: sourceChildSnapshot(child) };
        if (child.birthdayRejected) payload.birthday_rejected = true;
        const sortOrder = sortOrderBase + index;
        if (!row) {
            await insertCustomerChild(client, {
                id, ctx, leadId: sourceLeadId, bookingId: sourceBookingId, child, sourceKind, payload, sortOrder
            });
        } else if (edited.includes(row)) {
            await updateEditedChild(client, { id, ctx, row, child });
        } else {
            await updateSourceChild(client, { id, ctx, row, child, payload, sortOrder });
        }
    }

    if (ownDataStays && all.some(hiddenCopy)) {
        const now = await selectCustomerChildren(client, id, ctx);
        const uncovered = all.filter(copy => isCopyUncovered(copy, all, now));
        if (uncovered.length) await showHiddenCopies(client, { id, ctx, rows: uncovered, listedOnly: true });
    }
}

function hasOwnChildData(row) {
    return Boolean(row.dietaryTags.length || row.dietaryNote || row.bookingId);
}

/** What the duplicate cleanup wrote on a row it hid, or null for every other row. */
function hiddenCopy(row) {
    const cleanup = jsonObject(row.sourcePayload.duplicate_cleanup, null);
    return cleanup && row.superseded && row.sourceKind === `${cleanup.source_kind}_duplicate` ? cleanup : null;
}

/** The row that shows the child of a hidden copy. A later run may have hidden the first one too. */
function keptRow(copy, rows) {
    let row = copy;
    for (let cleanup = hiddenCopy(row); cleanup; cleanup = row && hiddenCopy(row)) {
        row = rows.find(other => String(other.id) === String(cleanup.kept_child_id));
    }
    return row;
}

/**
 * Hidden copies whose lead now says something the card does not show, such as an allergy
 * in the note. They come back before the lead is saved. A child a person removed from
 * the card stays removed.
 */
function copiesWithNews({ all, matches }, { sourceKind, sourceLeadId, children }) {
    if (!sourceLeadId) return [];
    const shownNotes = child => children.filter((other, index) => matches[index] && isSameRemovedChild(other, child)).map(other => other.note);
    return all.filter(copy => {
        const cleanup = hiddenCopy(copy);
        if (!cleanup || cleanup.source_kind !== sourceKind || Number(copy.leadId) !== sourceLeadId) return false;
        const kept = keptRow(copy, all);
        const onCard = kept && (!kept.superseded || all.some(row => !row.superseded
            && (childIdentityName(row) === childIdentityName(copy) || row.birthday === copy.birthday)));
        return onCard && children.some((child, index) => {
            if (matches[index] || !isSameRemovedChild(child, copy)) return false;
            if (child.note && child.note !== copy.note) return true;
            // The kept row is of this same lead: does it still show this child and note?
            const notes = isSameSource(kept, copy, cleanup) ? shownNotes(child) : null;
            return Boolean(notes) && (!notes.length || Boolean(child.note && !notes.includes(child.note)));
        });
    });
}

function isSameSource(kept, copy, cleanup) {
    return String(kept.leadId) === String(copy.leadId)
        && (kept.sourceKind === cleanup.source_kind || isEditedSourceRow(kept, cleanup.source_kind, Number(copy.leadId)));
}

/**
 * The kept row stopped showing what the copy says because its own source changed or
 * dropped the child. The source of the copy still says it, so the copy must be seen again.
 */
function isCopyUncovered(copy, before, now) {
    const cleanup = hiddenCopy(copy);
    const kept = cleanup && keptRow(copy, before);
    if (!kept || isSameSource(kept, copy, cleanup)) return false;
    const current = now.find(row => row.id === kept.id);
    return !current || [childIdentityName, row => row.birthday, row => row.note || null]
        .some(field => field(copy) && field(kept) === field(copy) && field(current) !== field(copy));
}

/**
 * Makes copies hidden by the duplicate cleanup ordinary rows again, exactly as they were.
 * `listedOnly` skips a copy whose removal is gone: its lead no longer lists the child.
 */
async function showHiddenCopies(client, { id, ctx, rows, listedOnly = false }) {
    // Only one row of a customer may hold the legacy fields.
    const { rows: shown } = await client.query(
        `UPDATE customer_children cc
         SET source_kind = source_payload #>> '{duplicate_cleanup,source_kind}',
             updated_at = (source_payload #>> '{duplicate_cleanup,updated_at}')::timestamptz,
             source_payload = source_payload - 'manual_review' - 'duplicate_cleanup'
         FROM (SELECT id, (source_payload #>> '{duplicate_cleanup,removal_id}')::bigint AS removal_id
               FROM customer_children WHERE id = ANY($3::bigint[])) hidden
         WHERE cc.id = hidden.id AND cc.customer_id = $1 AND cc.business_context = $2
           AND (NOT $4::boolean OR hidden.removal_id IS NULL OR EXISTS (SELECT 1 FROM customer_child_removals r WHERE r.id = hidden.removal_id))
           AND (cc.source_payload #>> '{duplicate_cleanup,source_kind}' <> 'legacy_customer_child' OR NOT EXISTS (
               SELECT 1 FROM customer_children taken
               WHERE taken.customer_id = $1 AND taken.business_context = $2 AND taken.source_kind = 'legacy_customer_child'))
         RETURNING cc.id, hidden.removal_id`,
        [id, ctx, rows.map(row => row.id), listedOnly]
    );
    await client.query(
        `DELETE FROM customer_child_removals
         WHERE customer_id = $1 AND business_context = $2 AND id = ANY($3::bigint[])`,
        [id, ctx, shown.map(row => row.removal_id).filter(Boolean)]
    );
    return shown.length;
}

/**
 * Marks a row whose child the source no longer lists. Rows deleted just before are
 * simply not found. A row is marked once: a card save or a review answers the
 * question until the source lists the child again.
 */
async function markForReview(client, { id, ctx, row, sourceLeadId }) {
    const previous = jsonObject(row.sourcePayload.previous_source_payload, null);
    if (row.superseded || row.sourcePayload.missing_in_source || previous?.missing_in_source) return;
    const payload = { ...row.sourcePayload, needs_review: true, missing_in_source: true };
    // One row per customer may hold the legacy fields, so a kept one steps aside.
    const sourceKind = sourceLeadId ? row.sourceKind : `${row.sourceKind}_kept`;
    await client.query(
        `UPDATE customer_children
         SET source_kind = $4, source_payload = $5::jsonb, updated_at = NOW()
         WHERE id = $1
           AND customer_id = $2
           AND business_context = $3`,
        [row.id, id, ctx, sourceKind, JSON.stringify(payload)]
    );
}

function isEditedSourceRow(row, sourceKind, sourceLeadId) {
    return Boolean(sourceLeadId) && Number(row.leadId) === sourceLeadId
        && row.sourceKind !== sourceKind
        && row.sourcePayload.previous_source_kind === sourceKind;
}

async function updateEditedChild(client, { id, ctx, row, child }) {
    const before = editedRowSource(row) || {};
    const after = sourceChildSnapshot(child);
    const shown = sourceChildSnapshot(row);
    // A value erased in the lead does not erase it on a card people maintain.
    for (const field of SOURCE_FIELDS) after[field] = after[field] ?? before[field] ?? null;
    const { missing_in_source: marked, ...cardPayload } = row.sourcePayload;
    const { missing_in_source: reviewed, ...previousPayload } = jsonObject(row.sourcePayload.previous_source_payload, {});
    if (marked) delete cardPayload.needs_review;
    if (!marked && !reviewed && SOURCE_FIELDS.every(field => before[field] === after[field])) return;

    const next = { ...row };
    for (const field of SOURCE_FIELDS) {
        if (before[field] === shown[field]) next[field] = after[field];
    }
    const payload = {
        ...cardPayload,
        previous_source_payload: { ...previousPayload, source_child: after }
    };
    await updateSourceChild(client, { id, ctx, row, child: next, payload, sortOrder: row.sortOrder });
}

async function updateSourceChild(client, { id, ctx, row, child, payload, sortOrder }) {
    // These sources carry no dietary data, so an empty value is not a request to clear it.
    const next = {
        ...child,
        dietaryTags: child.dietaryTags.length ? child.dietaryTags : row.dietaryTags,
        dietaryNote: child.dietaryNote || row.dietaryNote
    };
    const sourcePayload = { ...payload };
    if (row.manualReview) {
        // A review covers the data it was made on; changed data is shown again.
        const unchanged = customerChildContentKey(next) === customerChildContentKey(row);
        delete sourcePayload.manual_review;
        delete sourcePayload.manualReview;
        sourcePayload[unchanged ? 'manual_review' : 'previous_manual_review'] = row.manualReview;
    }
    await client.query(
        `UPDATE customer_children
         SET name = $4, birthday = $5, age_snapshot = $6, note = $7,
             source_payload = $8::jsonb, sort_order = $9,
             dietary_tags = $10::text[], dietary_note = $11, updated_at = NOW()
         WHERE id = $1
           AND customer_id = $2
           AND business_context = $3`,
        [
            row.id, id, ctx,
            next.name, next.birthday, next.ageSnapshot, next.note,
            JSON.stringify(sourcePayload), sortOrder,
            next.dietaryTags, next.dietaryNote
        ]
    );
}

async function insertCustomerChild(client, { id, ctx, leadId = null, bookingId = null, child, sourceKind, payload, sortOrder }) {
    await client.query(
        `INSERT INTO customer_children (
            business_context, customer_id, lead_id, booking_id, name, birthday, age_snapshot, note,
            source_kind, source_payload, sort_order, dietary_tags, dietary_note
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12::text[], $13)`,
        [
            ctx, id, leadId, bookingId,
            child.name, child.birthday, child.ageSnapshot, child.note,
            sourceKind, JSON.stringify(payload), sortOrder,
            child.dietaryTags, child.dietaryNote
        ]
    );
}

async function replaceCustomerChildren(
    customerId,
    children,
    businessContext = DEFAULT_BUSINESS_CONTEXT,
    source = {},
    options = {}
) {
    const id = Number(customerId);
    if (!Number.isInteger(id) || id <= 0) {
        throw new CustomerChildrenError('customerId must be a positive integer', {
            code: 'VALIDATION_CUSTOMER_ID_INVALID',
            details: { field: 'customerId' }
        });
    }

    const ctx = normalizeBusinessContext(businessContext);
    const sourceKind = cleanText(source.sourceKind || source.kind || 'manual', CHILD_SOURCE_KIND_MAX) || 'manual';
    const requireName = source.requireName === true;
    const sourceLeadId = positiveIntegerOrNull(source.sourceLeadId ?? source.leadId ?? source.lead_id);
    const sourceBookingId = positiveIntegerOrNull(source.sourceBookingId ?? source.bookingId ?? source.booking_id);
    const sortOrderBase = Number.isInteger(Number(source.sortOrderBase)) ? Number(source.sortOrderBase) : 0;
    const normalized = (Array.isArray(children) ? children : [])
        .slice(0, MAX_CHILDREN_PER_CUSTOMER)
        .map((child, index) => {
            const row = normalizeChildInput(child, index, { requireName });
            return row && { ...row, id: positiveIntegerOrNull(child.id) };
        })
        .filter(Boolean);
    // Lead sync and repair both rebuild their own rows. The original date
    // stays on the lead and in provenance, never on a new child's birthday.
    const leadToday = sourceLeadId && sourceKind === 'lead_celebrant' ? kyivDate() : null;
    const rejected = child => leadToday && child.birthday && child.birthday > leadToday;
    const sourcePayloadBase = jsonObject(source.sourcePayload || source.payload, {});

    const payloadFor = index => ({
        ...sourcePayloadBase,
        source: source.source || sourceKind,
        source_lead_id: sourceLeadId,
        source_booking_id: sourceBookingId,
        input_index: index,
        copy_rule: source.copyRule || 'replace_customer_children'
    });

    return withTransaction(options, async client => {
        // Card and lead saves take the customer first, so parallel saves queue up
        // instead of adding a child twice or blocking each other.
        await client.query(
            `SELECT id FROM customers
             WHERE id = $1 AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
             FOR NO KEY UPDATE`,
            [id, ctx]
        );
        if (source.replaceAllForCustomer === true) {
            await applyCustomerChildrenEdit(client, { id, ctx, children: normalized, sourceKind, payloadFor });
            return listCustomerChildren(id, ctx, { client });
        }
        if (sourceLeadId) {
            if (normalized.some(rejected)) {
                // A rejected date must not overwrite a synced child: leave
                // the previously synced set intact until the lead is fixed.
                const existing = await listCustomerChildren(id, ctx, { client });
                if (existing.some(row => (row.sourceKind === sourceKind && Number(row.leadId) === sourceLeadId)
                    || isEditedSourceRow(row, sourceKind, sourceLeadId))) {
                    return options.reportSkippedLeadSync ? null : existing;
                }
            }
        }

        await syncSourceChildren(client, {
            id, ctx, sourceKind, sourceLeadId, sourceBookingId, sortOrderBase, payloadFor,
            children: normalized.map(child => (rejected(child) ? { ...child, birthday: null, birthdayRejected: true } : child))
        });

        return listCustomerChildren(id, ctx, { client });
    });
}

function buildLegacyChildProjection(customerRow = {}) {
    const name = cleanText(customerRow.childName ?? customerRow.child_name, CHILD_NAME_MAX);
    const birthday = dateOnlyFromRow(customerRow.childBirthday ?? customerRow.child_birthday);
    if (!name && !birthday) return [];

    return [{
        id: null,
        businessContext: customerRow.businessContext || customerRow.business_context || DEFAULT_BUSINESS_CONTEXT,
        customerId: customerRow.id ?? customerRow.customerId ?? customerRow.customer_id ?? null,
        leadId: customerRow.leadId ?? customerRow.lead_id ?? null,
        bookingId: null,
        name,
        birthday,
        ageSnapshot: null,
        note: null,
        dietaryTags: [],
        dietaryNote: null,
        sourceKind: 'legacy_customer_fields',
        sourcePayload: {
            source_table: 'customers',
            child_name: name,
            child_birthday: birthday,
            fallback_projection: true
        },
        sortOrder: 0,
        createdAt: null,
        updatedAt: null,
        legacy: true
    }];
}

function buildCustomerChildrenProjection(customerRow = {}, canonicalRows = []) {
    const context = customerRow.businessContext || customerRow.business_context || null;
    const rows = (Array.isArray(canonicalRows) ? canonicalRows : [])
        .filter(row => !context || (row.businessContext || row.business_context || DEFAULT_BUSINESS_CONTEXT) === context);
    const projection = rows
        .map(mapCustomerChildRow)
        .filter(child => !child.superseded)
        .filter(customerChildHasData)
        .sort((a, b) => (a.sortOrder - b.sortOrder) || ((a.id || 0) - (b.id || 0)));

    return rows.length ? projection : buildLegacyChildProjection(customerRow);
}

/**
 * The customers.child_name snapshot after a lead sync: the lead's child if it is
 * really on the card, otherwise the first named child there, otherwise nothing.
 */
function savedChildName(savedChildren, leadChildName, businessContext = DEFAULT_BUSINESS_CONTEXT) {
    const names = buildCustomerChildrenProjection({ businessContext }, savedChildren).map(child => child.name).filter(Boolean);
    return names.find(name => name === leadChildName) || names[0] || null;
}

function buildLegacyChildSnapshot(children = [], fallback = {}) {
    const rows = Array.isArray(children) ? children : [];
    const first = rows.find(child => {
        if (!child || typeof child !== 'object') return false;
        return cleanText(child.name ?? child.childName ?? child.child_name, CHILD_NAME_MAX)
            || dateOnlyFromRow(child.birthday ?? child.birthDate ?? child.birth_date ?? child.childBirthday ?? child.child_birthday);
    }) || null;

    const name = first
        ? cleanText(first.name ?? first.childName ?? first.child_name, CHILD_NAME_MAX)
        : cleanText(fallback.childName ?? fallback.child_name, CHILD_NAME_MAX);
    const birthday = first
        ? dateOnlyFromRow(first.birthday ?? first.birthDate ?? first.birth_date ?? first.childBirthday ?? first.child_birthday)
        : dateOnlyFromRow(fallback.childBirthday ?? fallback.child_birthday);

    return {
        childName: name || null,
        childBirthday: birthday || null
    };
}

function customerChildrenNameDisplay(children = [], options = {}) {
    const limit = Number.isInteger(Number(options.limit)) ? Math.max(1, Number(options.limit)) : 8;
    const names = (Array.isArray(children) ? children : [])
        .map(child => cleanText(child?.name, CHILD_NAME_MAX))
        .filter(Boolean);
    if (!names.length) return null;
    const visible = names.slice(0, limit);
    const suffix = names.length > visible.length ? ` +${names.length - visible.length}` : '';
    return `${visible.join(', ')}${suffix}`;
}

function customerChildrenBirthdayDisplay(children = [], options = {}) {
    const limit = Number.isInteger(Number(options.limit)) ? Math.max(1, Number(options.limit)) : 8;
    const birthdays = (Array.isArray(children) ? children : [])
        .map(child => dateOnlyFromRow(child?.birthday ?? child?.childBirthday ?? child?.child_birthday))
        .filter(Boolean);
    if (!birthdays.length) return null;
    const visible = birthdays.slice(0, limit);
    const suffix = birthdays.length > visible.length ? ` +${birthdays.length - visible.length}` : '';
    return `${visible.join(', ')}${suffix}`;
}

function customerChildLineDisplay(child = {}) {
    const name = cleanText(child?.name ?? child?.childName ?? child?.child_name, CHILD_NAME_MAX);
    const birthday = dateOnlyFromRow(child?.birthday ?? child?.birthDate ?? child?.birth_date ?? child?.childBirthday ?? child?.child_birthday);
    if (name && birthday) return `${name} (${birthday})`;
    return name || birthday || null;
}

function customerChildrenFullDisplay(children = [], options = {}) {
    const limit = Number.isInteger(Number(options.limit)) ? Math.max(1, Number(options.limit)) : 12;
    const rows = (Array.isArray(children) ? children : [])
        .map(customerChildLineDisplay)
        .filter(Boolean);
    if (!rows.length) return null;
    const visible = rows.slice(0, limit);
    const suffix = rows.length > visible.length ? ` +${rows.length - visible.length}` : '';
    return `${visible.join(', ')}${suffix}`;
}

function firstCustomerChild(children = []) {
    return (Array.isArray(children) ? children : []).find(child =>
        child && customerChildHasData(child)
    ) || null;
}

module.exports = {
    childIdentityName,
    CustomerChildrenError,
    LEGACY_CHILD_FIELD_POLICY,
    CUSTOMER_CHILD_DISPLAY_POLICY,
    validateChildBirthday,
    assertNoNewFutureBirthday,
    normalizeChildInput,
    listCustomerChildren,
    replaceCustomerChildren,
    buildCustomerChildrenProjection,
    buildLegacyChildSnapshot,
    savedChildName,
    customerChildrenNameDisplay,
    customerChildrenBirthdayDisplay,
    customerChildrenFullDisplay,
    firstCustomerChild,
    mapCustomerChildRow,
    isCustomerChildrenStorageMissing,
    editedRowSource,
    rememberCardRemovals,
    showHiddenCopies
};
