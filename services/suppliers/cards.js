'use strict';

/**
 * The card of a supplier. A supplier IS a contractor: `contractors` stays the only list of companies and people,
 * `contractor_supplier_profiles` holds what the old card had no place for.
 */
const crypto = require('node:crypto');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { businessRecipientSql } = require('../businessUserAccess');
const { SupplierError, badField } = require('./errors');
const input = require('./input');
const journal = require('./journal');
const { ofPark } = require('./parkWarehouse');
const { CATEGORIES, VERIFICATION } = require('./policy');

// The fields of `contractors` that people edit in a card. Receipts and ratings write other columns, so they never
// look like somebody else's edit.
const CONTRACTOR_FIELDS = Object.freeze(['name', 'specialty', 'telegram_chat_id', 'telegram_username', 'phone', 'notes', 'is_active', 'category',
    'sla_response_minutes', 'preferred_channel', 'first_message_template', 'repeat_order_template', 'intro_context', 'ordering_notes',
    'is_preferred', 'reliability_score', 'price_note', 'lead_time_days', 'minimum_order_note']);
const PROFILE_FIELDS = Object.freeze(['supplies_goods', 'provides_services', 'review_on', 'responsible_user_id', 'legal_name', 'tax_code', 'email',
    'website', 'payment_terms', 'delivery_terms', 'return_terms', 'min_order_amount', 'contacts', 'documents']);
const PROFILE_SELECT = `contractor_id, supplies_goods, provides_services, verification_status, verification_note, verified_by_user_id, verified_at,
    to_char(review_on, 'YYYY-MM-DD') AS review_on, responsible_user_id, legal_name, tax_code, email, website, payment_terms, delivery_terms,
    return_terms, min_order_amount, contacts, documents, updated_at`;

function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
    }
    return value ?? null;
}

/** Changes only when somebody edited the card, from any screen. Two tabs compare it before saving. */
function cardRevision(contractor, profile) {
    const state = [CONTRACTOR_FIELDS.map(field => stable(contractor[field])), PROFILE_FIELDS.map(field => stable(profile?.[field]))];
    return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex').slice(0, 20);
}

function list(value, field, max, map) {
    if (value === undefined) return undefined;
    if (value === null) return [];
    if (!Array.isArray(value) || value.length > max) throw badField(field, `Не більше ${max} записів.`);
    return value.map((item, index) => map(item && typeof item === 'object' ? item : {}, `${field}.${index}`)).filter(Boolean);
}

function readContact(item, field) {
    const contact = {
        name: input.text(item.name ?? '', `${field}.name`, 120, { label: 'Імʼя контакту' }),
        role: input.text(item.role ?? '', `${field}.role`, 120, { label: 'Посада' }),
        phone: input.text(item.phone ?? '', `${field}.phone`, 40, { label: 'Телефон' }),
        email: readEmail(item.email ?? '', `${field}.email`)
    };
    return Object.values(contact).some(Boolean) ? contact : null;
}

function readDocument(item, field) {
    const document = {
        title: input.text(item.title ?? '', `${field}.title`, 160, { label: 'Назва документа' }),
        url: input.link(item.url ?? '', `${field}.url`, 'Посилання на документ')
    };
    if (!document.title && !document.url) return null;
    if (!document.url) throw badField(`${field}.url`, 'Додайте посилання на документ.');
    return { title: document.title || 'Документ', url: document.url };
}

function readEmail(value, field) {
    const email = input.text(value, field, 160, { label: 'Пошта' });
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badField(field, 'Пошта: перевірте адресу.');
    return email;
}

/** `undefined` means «not sent, keep as is». */
function readProfile(body = {}) {
    const profile = {
        supplies_goods: body.goods === undefined ? undefined : body.goods === true,
        provides_services: body.services === undefined ? undefined : body.services === true,
        review_on: input.day(body.reviewOn, 'reviewOn', 'Коли переглянути'),
        responsible_user_id: body.responsibleUserId === undefined ? undefined : body.responsibleUserId ? input.id(body.responsibleUserId) || -1 : null,
        legal_name: input.text(body.legalName, 'legalName', 200, { label: 'Юридична назва' }),
        tax_code: input.text(body.companyCode, 'companyCode', 20, { label: 'Код' }),
        email: readEmail(body.email, 'email'),
        website: input.link(body.website, 'website', 'Сайт'),
        payment_terms: input.text(body.paymentTerms, 'paymentTerms', 1000, { label: 'Оплата' }),
        delivery_terms: input.text(body.deliveryTerms, 'deliveryTerms', 1000, { label: 'Доставка' }),
        return_terms: input.text(body.returnTerms, 'returnTerms', 1000, { label: 'Повернення' }),
        min_order_amount: input.decimal(body.minOrderAmount, 'minOrderAmount', { label: 'Мінімальна сума' }),
        contacts: list(body.contacts, 'contacts', 20, readContact),
        documents: list(body.documents, 'documents', 30, readDocument)
    };
    return profile;
}

async function loadProfile(db, contractorId, { lock = false } = {}) {
    const { rows } = await db.query(`SELECT ${PROFILE_SELECT} FROM contractor_supplier_profiles WHERE contractor_id = $1${lock ? ' FOR UPDATE' : ''}`, [contractorId]);
    return rows[0] || null;
}

/** SQL: does the account `alias` work in Park now? Contractors belong to Park, so only such a person answers for one. */
function worksInParkSql(params, alias) {
    return `(${alias}.is_active IS DISTINCT FROM FALSE ${businessRecipientSql(DEFAULT_BUSINESS_CONTEXT, params, alias).condition})`;
}

async function assertResponsible(db, userId) {
    const params = [userId];
    const { rows } = await db.query(`SELECT 1 FROM users u WHERE u.id = $1 AND ${worksInParkSql(params, 'u')}`, params);
    if (!rows.length) throw badField('responsibleUserId', 'Відповідального не знайдено серед працівників або його обліковий запис вимкнено.');
}

/** What an old card gives, before anybody has marked it: the same rule as in the directory. */
async function guessKind(db, contractorId) {
    const linked = (await db.query('SELECT 1 FROM contractor_stock_links WHERE contractor_id = $1 LIMIT 1', [contractorId])).rows.length > 0;
    return { supplies_goods: linked, provides_services: !linked };
}

/** Save the sent fields of the profile. The caller holds the contractor row and the transaction. */
async function saveProfile(client, { contractorId, body, actor }) {
    const next = readProfile(body);
    const current = await loadProfile(client, contractorId, { lock: true });
    if (next.responsible_user_id && next.responsible_user_id !== current?.responsible_user_id) await assertResponsible(client, next.responsible_user_id);
    const known = current || await guessKind(client, contractorId);
    const row = Object.fromEntries(PROFILE_FIELDS.map(field => [field, (next[field] === undefined ? known[field] : next[field]) ?? null]));
    if (!row.supplies_goods && !row.provides_services) throw badField('goods', 'Позначте, що дає постачальник: товари, послуги або обидва.');
    const params = PROFILE_FIELDS.map(field => (['contacts', 'documents'].includes(field) ? JSON.stringify(row[field] || []) : row[field]));
    const columns = PROFILE_FIELDS.join(', ');
    const { rows } = await client.query(
        `INSERT INTO contractor_supplier_profiles (contractor_id, business_context, created_by_user_id, updated_by_user_id, ${columns})
         VALUES ($1, $2, $3, $3, ${PROFILE_FIELDS.map((_, index) => `$${index + 4}`).join(', ')})
         ON CONFLICT (contractor_id) DO UPDATE SET ${PROFILE_FIELDS.map(field => `${field} = EXCLUDED.${field}`).join(', ')},
             updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()
         RETURNING ${PROFILE_SELECT}`,
        [contractorId, DEFAULT_BUSINESS_CONTEXT, actor.userId, ...params]
    );
    return rows[0];
}

// What a supplier is recognised by: a twin is looked for by these, and a change of them is written down with both values.
function identityOf(contractor, profile) {
    return {
        name: contractor.name, phone: contractor.phone || null, telegram: contractor.telegram_username || null,
        legalName: profile?.legal_name || null, companyCode: profile?.tax_code || null
    };
}

function identityChanges(before, after) {
    return Object.keys(after).filter(field => after[field] !== before[field]).map(field => ({ field, from: before[field], to: after[field] }));
}

/**
 * The same company must not get a second card, neither by a new card nor by a change of an old one (`exceptId`). Only the
 * sent values are compared. The person answers «це інша компанія» with `allowDuplicate`, and then nobody calls this.
 */
async function assertNoTwin(client, { name, phone, companyCode, telegram }, { exceptId = 0, hint = '' } = {}) {
    // One at a time: a double click waits here and then finds the card of the first one.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('supplier_card_create')::bigint)");
    const digits = String(phone || '').replace(/\D/g, '');
    const { rows } = await client.query(
        `SELECT c.id, c.name, c.is_active FROM contractors c LEFT JOIN contractor_supplier_profiles p ON p.contractor_id = c.id
          WHERE c.id <> $5
            AND (lower(btrim(regexp_replace(c.name, '\\s+', ' ', 'g'))) = lower(btrim(regexp_replace($1::text, '\\s+', ' ', 'g')))
             OR (length($2) >= 9 AND right(regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g'), 9) = right($2, 9))
             OR ($3::text IS NOT NULL AND p.tax_code = $3)
             OR ($4::text IS NOT NULL AND lower(c.telegram_username) = lower($4)))
          ORDER BY c.is_active DESC, c.id LIMIT 1`,
        [name || null, digits, companyCode || null, telegram || null, exceptId]
    );
    if (rows.length) {
        throw new SupplierError(409, 'supplier_exists', `Схожа картка вже є: ${rows[0].name}${rows[0].is_active ? '' : ' (в архіві)'}.${hint && ' ' + hint}`,
            { existing: { id: rows[0].id, name: rows[0].name } });
    }
}

/**
 * After an edit from any screen: refuse a twin, take the verification back when the legal details have changed (whoever
 * vouched for the old ones has not seen the new ones), and write the change down. Returns true when the verification fell.
 */
async function finishEdit(client, { before, after, allowDuplicate, hint, actor }) {
    const contractorId = after.contractor.id;
    if (cardRevision(before.contractor, before.profile) === cardRevision(after.contractor, after.profile)) return false;
    const changes = identityChanges(identityOf(before.contractor, before.profile), identityOf(after.contractor, after.profile));
    if (changes.length && allowDuplicate !== true) {
        await assertNoTwin(client, Object.fromEntries(changes.map(({ field, to }) => [field, to])), { exceptId: contractorId, hint });
    }
    const archived = (before.contractor.is_active !== false) !== (after.contractor.is_active !== false);
    const event = archived ? after.contractor.is_active === false ? 'supplier.archived' : 'supplier.restored' : 'supplier.edited';
    const parentEventId = await journal.record(client, event, { actor, contractorId, details: changes.length ? { changes } : {} });
    if (after.profile?.verification_status !== 'verified' || !changes.some(({ field }) => ['legalName', 'companyCode'].includes(field))) return false;
    await client.query(
        `UPDATE contractor_supplier_profiles SET verification_status = 'candidate', verification_note = NULL, verified_by_user_id = NULL, verified_at = NULL,
                updated_at = NOW() WHERE contractor_id = $1`, [contractorId]);
    await journal.record(client, 'supplier.candidate', { actor, contractorId, parentEventId, details: { from: 'verified', reason: 'details_changed' } });
    return true;
}

const LIKE = value => `%${String(value).replace(/[\\%_]/g, '\\$&')}%`;

// Before anybody marks the card, a linked stock item says «goods» and its absence says «services».
const GOODS_SQL = 'COALESCE(p.supplies_goods, EXISTS (SELECT 1 FROM contractor_stock_links l WHERE l.contractor_id = c.id))';
const SERVICES_SQL = 'COALESCE(p.provides_services, NOT EXISTS (SELECT 1 FROM contractor_stock_links l WHERE l.contractor_id = c.id))';

function shapeSummary(row) {
    const rating = Number(row.total_ratings) > 0 ? Number(row.avg_quality) : Number(row.reliability_score) > 0 ? Number(row.reliability_score) : null;
    return {
        id: row.id,
        name: row.name,
        category: row.category || 'general',
        categoryLabel: CATEGORIES[row.category] || row.category || CATEGORIES.general,
        isActive: row.is_active !== false,
        isPreferred: row.is_preferred === true,
        goods: row.goods === true,
        services: row.services === true,
        status: row.verification_status || 'candidate',
        statusLabel: VERIFICATION[row.verification_status || 'candidate'],
        reviewOn: row.review_on || null,
        phone: row.phone || null,
        telegramUsername: row.telegram_username || null,
        responsible: row.responsible_user_id ? { id: row.responsible_user_id, name: row.responsible_name || null, works: row.responsible_works === true } : null,
        leadTimeDays: row.lead_time_days ?? null,
        rating,
        stockItemCount: Number(row.stock_item_count || 0),
        openPurchaseCount: Number(row.open_purchase_count || 0),
        lastOrderedAt: row.last_ordered_at || null
    };
}

const summarySelect = params => `SELECT c.*, to_char(p.review_on, 'YYYY-MM-DD') AS review_on, p.verification_status, p.responsible_user_id,
        ${GOODS_SQL} AS goods, ${SERVICES_SQL} AS services,
        COALESCE(NULLIF(u.name, ''), u.username) AS responsible_name, ${worksInParkSql(params, 'u')} AS responsible_works,
        (SELECT COUNT(*) FROM contractor_stock_links l JOIN warehouse_stock ws ON ws.id = l.warehouse_stock_id AND ${ofPark('ws')}
          WHERE l.contractor_id = c.id) AS stock_item_count,
        (SELECT COUNT(*) FROM contractor_ratings r WHERE r.contractor_id = c.id) AS total_ratings,
        (SELECT COUNT(*) FROM procurement_lists pl WHERE pl.contractor_id = c.id AND pl.status IN ('draft', 'approved', 'in_progress', 'purchased')) AS open_purchase_count`;
const SUMMARY_FROM = `FROM contractors c
    LEFT JOIN contractor_supplier_profiles p ON p.contractor_id = c.id
    LEFT JOIN users u ON u.id = p.responsible_user_id`;

/** The directory: one list of contractors with filters. */
async function listSuppliers(db, query = {}) {
    const params = [];
    const where = [];
    const bind = value => { params.push(value); return '$' + params.length; };
    where.push(`c.is_active IS ${query.archived === 'true' ? 'FALSE' : 'NOT FALSE'}`);
    const search = String(query.q || '').trim().slice(0, 100);
    if (search) {
        const like = bind(LIKE(search));
        const digits = search.replace(/\D/g, '');
        where.push(`(c.name ILIKE ${like} OR COALESCE(c.telegram_username, '') ILIKE ${like} OR COALESCE(c.notes, '') ILIKE ${like}
            OR COALESCE(c.ordering_notes, '') ILIKE ${like} OR COALESCE(p.legal_name, '') ILIKE ${like} OR COALESCE(p.tax_code, '') ILIKE ${like}
            OR COALESCE(p.contacts::text, '') ILIKE ${like}
            ${digits.length >= 3 ? `OR regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g') LIKE ${bind(`%${digits}%`)}` : ''}
            OR EXISTS (SELECT 1 FROM contractor_stock_links l JOIN warehouse_stock ws ON ws.id = l.warehouse_stock_id AND ${ofPark('ws')}
                        WHERE l.contractor_id = c.id AND (ws.name ILIKE ${like} OR COALESCE(l.contractor_sku, '') ILIKE ${like})))`);
    }
    if (query.kind === 'goods') where.push(GOODS_SQL);
    if (query.kind === 'services') where.push(SERVICES_SQL);
    if (VERIFICATION[query.status]) where.push(`COALESCE(p.verification_status, 'candidate') = ${bind(query.status)}`);
    if (query.category) where.push(`COALESCE(NULLIF(c.category, ''), 'general') = ${bind(String(query.category).slice(0, 80))}`);
    if (input.id(query.responsible)) where.push(`p.responsible_user_id = ${bind(input.id(query.responsible))}`);
    const limit = Math.min(Math.max(input.id(query.limit) || 100, 1), 200);
    const offset = input.id(query.offset) || 0;
    const { rows } = await db.query(
        `${summarySelect(params)}, COUNT(*) OVER () AS total ${SUMMARY_FROM}
          WHERE ${where.join(' AND ')}
          ORDER BY (COALESCE(p.verification_status, 'candidate') = 'suspended'), c.is_preferred DESC NULLS LAST, lower(c.name), c.id
          LIMIT ${bind(limit)} OFFSET ${bind(offset)}`,
        params
    );
    const total = Number(rows[0]?.total || 0);
    return { suppliers: rows.map(shapeSummary), total, nextOffset: offset + rows.length < total ? offset + rows.length : null };
}

/** Everything about one supplier. */
async function getSupplier(db, contractorId) {
    const params = [contractorId];
    const { rows: [row] } = await db.query(`${summarySelect(params)} ${SUMMARY_FROM} WHERE c.id = $1`, params);
    if (!row) throw new SupplierError(404, 'supplier_not_found', 'Картку не знайдено. Можливо, її видалили.');
    const profile = await loadProfile(db, contractorId);
    const verifier = profile?.verified_by_user_id
        ? (await db.query("SELECT COALESCE(NULLIF(name, ''), username) AS name FROM users WHERE id = $1", [profile.verified_by_user_id])).rows[0] : null;
    const items = await db.query(
        `SELECT l.warehouse_stock_id, ws.name, ws.unit, ws.quantity, ws.is_active, wl.name AS location_name, l.contractor_sku, l.last_price,
                l.lead_time_days, l.minimum_order_qty, l.is_primary, l.updated_at,
                (SELECT COUNT(*) FROM contractor_stock_links other WHERE other.warehouse_stock_id = l.warehouse_stock_id AND other.is_primary) AS primaries
           FROM contractor_stock_links l
           JOIN warehouse_stock ws ON ws.id = l.warehouse_stock_id AND ${ofPark('ws')}
           LEFT JOIN warehouse_locations wl ON wl.id = ws.location_id AND ${ofPark('wl')}
          WHERE l.contractor_id = $1 ORDER BY ws.is_active DESC, ws.name, ws.id LIMIT 200`, [contractorId]);
    const purchases = await db.query(
        `SELECT pl.id, pl.title, pl.status, pl.planned_date, pl.total_estimated, pl.total_actual, pl.updated_at,
                COUNT(pi.id)::int AS item_count, COALESCE(SUM(pi.quantity), 0) AS ordered, COALESCE(SUM(pi.received_quantity), 0) AS received
           FROM procurement_lists pl LEFT JOIN procurement_items pi ON pi.list_id = pl.id
          WHERE pl.contractor_id = $1 GROUP BY pl.id ORDER BY pl.id DESC LIMIT 30`, [contractorId]);
    const ratings = await db.query(
        `SELECT reliability_score, quality_score, comment, rated_by, created_at FROM contractor_ratings
          WHERE contractor_id = $1 ORDER BY created_at DESC LIMIT 10`, [contractorId]);
    return {
        ...shapeSummary(row),
        preferredChannel: row.preferred_channel || 'phone',
        introContext: row.intro_context || null,
        firstMessageTemplate: row.first_message_template || null,
        repeatOrderTemplate: row.repeat_order_template || null,
        orderingNotes: row.ordering_notes || row.notes || null,
        reliabilityScore: Number(row.reliability_score || 0),
        priceNote: row.price_note || null,
        minimumOrderNote: row.minimum_order_note || null,
        lastOrderSummary: row.last_order_item_summary || null,
        lastOrderPrice: row.last_order_price || null,
        verification: {
            note: profile?.verification_note || null,
            by: verifier?.name || null,
            at: profile?.verified_at || null
        },
        legalName: profile?.legal_name || null,
        companyCode: profile?.tax_code || null,
        email: profile?.email || null,
        website: profile?.website || null,
        paymentTerms: profile?.payment_terms || null,
        deliveryTerms: profile?.delivery_terms || null,
        returnTerms: profile?.return_terms || null,
        minOrderAmount: profile?.min_order_amount || null,
        contacts: profile?.contacts || [],
        documents: profile?.documents || [],
        revision: cardRevision(row, profile),
        stockItems: items.rows.map(item => ({
            stockItemId: item.warehouse_stock_id, name: item.name, unit: item.unit, quantity: item.quantity, isActive: item.is_active !== false,
            locationName: item.location_name || null, supplierSku: item.contractor_sku || null, lastPrice: item.last_price,
            leadTimeDays: item.lead_time_days, minOrderQuantity: item.minimum_order_qty === null ? null : Number(item.minimum_order_qty),
            isPrimary: item.is_primary === true, primaryConflict: item.is_primary === true && Number(item.primaries) > 1, updatedAt: item.updated_at
        })),
        purchases: purchases.rows.map(item => ({
            id: item.id, title: item.title, status: item.status, plannedDate: item.planned_date, itemCount: item.item_count,
            ordered: Number(item.ordered), received: Number(item.received), totalEstimated: item.total_estimated, totalActual: item.total_actual,
            updatedAt: item.updated_at
        })),
        ratings: ratings.rows.map(item => ({
            reliability: item.reliability_score === null ? null : Number(item.reliability_score),
            quality: item.quality_score === null ? null : Number(item.quality_score),
            comment: item.comment || null, by: item.rated_by || null, at: item.created_at
        })),
        history: await journal.read(db, 'contractorId', contractorId, { limit: 30 })
    };
}

async function lockContractor(client, contractorId) {
    const { rows } = await client.query('SELECT * FROM contractors WHERE id = $1 FOR UPDATE', [contractorId]);
    if (!rows.length) throw new SupplierError(404, 'supplier_not_found', 'Картку не знайдено. Можливо, її видалили.');
    return rows[0];
}

/** 409 when the card is not the one this tab has been showing. */
async function assertRevision(client, contractor, expected) {
    if (expected === undefined || expected === null || expected === '') return;
    if (cardRevision(contractor, await loadProfile(client, contractor.id)) !== String(expected)) {
        throw new SupplierError(409, 'supplier_changed', 'Картку вже змінили в іншій вкладці чи іншою людиною. Оновіть її, щоб не стерти чужі зміни.');
    }
}

/** Verified, suspended or back to «not verified». The route has already checked the approval right. */
async function setVerification(client, { contractorId, body = {}, actor }) {
    const status = String(body.status || '');
    if (!VERIFICATION[status]) throw badField('status', 'Невідомий стан перевірки.');
    const note = input.text(body.note, 'note', 1000, { label: 'Підстава' }) || null;
    if (status !== 'candidate' && (!note || note.length < 3)) {
        throw badField('note', status === 'verified' ? 'Напишіть, на підставі чого перевірено.' : 'Напишіть, чому призупинено.');
    }
    const reviewOn = input.day(body.reviewOn, 'reviewOn', 'Коли переглянути');
    await lockContractor(client, contractorId);
    const current = await loadProfile(client, contractorId, { lock: true });
    const before = current?.verification_status || 'candidate';
    if (body.expectedStatus !== undefined && body.expectedStatus !== before) {
        throw new SupplierError(409, 'supplier_changed', 'Стан перевірки вже змінили. Оновіть картку.');
    }
    if (!current) await saveProfile(client, { contractorId, body: {}, actor });
    await client.query(
        `UPDATE contractor_supplier_profiles SET verification_status = $2::varchar, verification_note = $3,
                verified_by_user_id = CASE WHEN $2::varchar = 'verified' THEN $4::int END,
                verified_at = CASE WHEN $2::varchar = 'verified' THEN NOW() END,
                review_on = CASE WHEN $6 THEN $5::date ELSE review_on END, updated_by_user_id = $4, updated_at = NOW()
          WHERE contractor_id = $1`,
        [contractorId, status, note, actor.userId, reviewOn ?? null, reviewOn !== undefined]
    );
    await journal.record(client, 'supplier.' + status, { actor, contractorId, details: { from: before, note } });
}

/** A card with a story is switched off, not erased: its prices, purchases and ratings must stay readable. */
async function deleteBlocker(db, contractorId) {
    const { rows: [row] } = await db.query(
        `SELECT EXISTS (SELECT 1 FROM procurement_lists WHERE contractor_id = $1)
             OR EXISTS (SELECT 1 FROM procurement_items WHERE contractor_id = $1)
             OR EXISTS (SELECT 1 FROM auto_order_requests WHERE contractor_id = $1) AS purchases,
                EXISTS (SELECT 1 FROM contractor_tasks WHERE contractor_id = $1)
             OR EXISTS (SELECT 1 FROM contractor_ratings WHERE contractor_id = $1)
             OR EXISTS (SELECT 1 FROM contractor_escalations WHERE contractor_id = $1) AS work,
                EXISTS (SELECT 1 FROM contractor_stock_links WHERE contractor_id = $1 AND last_price IS NOT NULL)
             OR EXISTS (SELECT 1 FROM supplier_offers WHERE contractor_id = $1) AS prices,
                EXISTS (SELECT 1 FROM procurement_journal WHERE contractor_id = $1 AND event IN ('supplier.verified', 'supplier.suspended')) AS verified`, [contractorId]);
    if (row.purchases) return 'За карткою є закупівлі';
    if (row.work) return 'За карткою є завдання або оцінки';
    if (row.prices) return 'За карткою є ціни';
    if (row.verified) return 'Картку вже перевіряли';
    return null;
}

module.exports = {
    GOODS_SQL, SERVICES_SQL,
    CONTRACTOR_FIELDS, assertNoTwin, assertRevision, cardRevision, deleteBlocker, finishEdit, getSupplier, listSuppliers, loadProfile, lockContractor,
    readProfile, saveProfile, setVerification
};
