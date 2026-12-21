'use strict';

const { createHash } = require('node:crypto');
const { getVisibleBookingScope } = require('./bookingVisibility');

function conflict(code, publicMessage, details) {
    throw Object.assign(new Error(code), { statusCode: 409, code, publicMessage, details });
}

async function lockLead(client, id, context) {
    if (!Number.isSafeInteger(Number(id)) || Number(id) <= 0) {
        conflict('invalid_lead_reference', 'Некоректний номер ліда.');
    }
    const { rows } = await client.query(
        `SELECT l.*, l.event_date::text AS event_date FROM leads l
         WHERE l.id = $1 AND COALESCE(l.business_context, 'event_genix') = $2 FOR UPDATE`, [id, context]);
    if (!rows.length) conflict('lead_reference_unavailable', 'Лід недоступний.');
    return rows[0];
}

function requireActiveLead(lead) {
    if (lead.archived_at) conflict('lead_archived', 'Ліда архівовано. Бронювання не збережено.');
}

function phoneKey(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return /^380\d{9}$/.test(digits) ? digits.slice(2) : digits;
}

// A manual create or an earlier booking may have committed since the drawer
// opened. Reuse only a card created for this lead with the same identity.
function sameCreatedCustomer(row, draft) {
    const text = value => String(value || '').trim();
    const handle = value => text(value).replace(/^@+/, '').toLowerCase();
    return row.created_here && draft && text(draft.name) !== ''
        && text(row.name) === text(draft.name)
        && phoneKey(row.phone) === phoneKey(draft.phone)
        && handle(row.instagram) === handle(draft.instagram)
        && (!draft.childName || text(row.child_name) === text(draft.childName))
        && (!draft.childBirthday || row.birthday === draft.childBirthday);
}

async function leadCustomerChoices(db, lead, context, proposed = {}, user = null) {
    const phones = [lead.phone, proposed?.phone].map(phoneKey).filter(Boolean);
    const handles = [lead.instagram, proposed?.instagram]
        .map(v => String(v || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean);
    const params = [lead.id, context, lead.booking_id || null, phones, handles];
    const visibility = getVisibleBookingScope(user, params, 'b');
    const { rows } = await db.query(
        `WITH candidates AS (
            SELECT c.id, c.name,
                (COALESCE(c.lead_id = $1, false) OR EXISTS (
                    SELECT 1 FROM lead_customer_links x WHERE x.lead_id = $1
                      AND x.customer_id = c.id AND x.business_context = $2
                ) OR EXISTS (
                    SELECT 1 FROM bookings b WHERE b.id = $3 AND b.customer_id = c.id
                      AND COALESCE(b.business_context, 'event_genix') = $2
                      ${visibility.sql}
                )) AS linked,
                regexp_replace(regexp_replace(COALESCE(c.phone,''), '[^0-9]', '', 'g'),
                    '^38(?=0[0-9]{9}$)', '') = ANY($4::text[]) AS phone_match,
                lower(regexp_replace(trim(COALESCE(c.instagram,'')), '^@+', '')) = ANY($5::text[]) AS instagram_match
            FROM customers c
            WHERE COALESCE(c.business_context, 'event_genix') = $2 AND c.archived_at IS NULL
        ) SELECT * FROM candidates WHERE linked OR phone_match OR instagram_match
          ORDER BY linked DESC, id`, params);
    return rows;
}

function resolveChoice(choices, selected, createNew = false) {
    const linked = choices.filter(row => row.linked);
    const id = selected == null || selected === '' ? null : Number(selected);
    if (id !== null && (!Number.isSafeInteger(id) || id <= 0 ||
        (linked.length && !linked.some(row => row.id === id)))) {
        conflict('lead_customer_changed', 'Зв’язок клієнта змінився. Перевірте картку ліда.');
    }
    if (id) return id;
    if (linked.length === 1) return linked[0].id;
    if (linked.length > 1 || (choices.length && !createNew)) {
        conflict('lead_customer_choice_required', 'Оберіть клієнта або підтвердьте створення нової картки.');
    }
    return null;
}

function intentDigest(input) {
    const canonical = JSON.stringify(input, (_, value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
    return createHash('sha256').update(canonical).digest('hex');
}

// Server-authored interactions retain direct links and receipts under the lead lock.
async function bookingReceipts(db, leadId, context) {
    const { rows } = await db.query(
        `SELECT details FROM lead_interactions
         WHERE lead_id = $1 AND type = 'booking_handoff' AND details->>'businessContext' = $2
         ORDER BY id`, [leadId, context]);
    return rows.map(row => row.details);
}

function directIds(lead, receipts) {
    return [...new Set([lead.booking_id, ...receipts.map(item => item.bookingId)].filter(Boolean))];
}

async function prepareLeadWrite(client, booking, context, user, packageData = {}) {
    if (booking.leadId == null || booking.leadId === '') return null;
    if (booking.linkedTo || booking.leadAction === 'skip') {
        conflict('invalid_lead_reference', 'Перевірте прив’язку ліда.');
    }
    const lead = await lockLead(client, booking.leadId, context);
    const { leadRequestId: requestId, additionalFor, id, confirmedPastDate, ...main } = booking;
    if (requestId != null && (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId))) {
        conflict('invalid_lead_request', 'Некоректний ключ збереження.');
    }
    // The drawer regenerates creation timestamps on each submit.
    delete main.createdAt;
    const stableChild = ({ createdAt, ...child }) => child;
    const digest = intentDigest({
        main, ...packageData,
        linked: packageData.linked?.map(stableChild) || [],
        banquetActivities: packageData.banquetActivities?.map(stableChild) || []
    });
    const receipts = await bookingReceipts(client, lead.id, context);
    const params = [directIds(lead, receipts), context];
    const scope = getVisibleBookingScope(user, params, 'b');
    const { rows } = await client.query(
        `SELECT b.id, b.status, (${scope.condition}) AS visible
         FROM bookings b WHERE b.id = ANY($1::text[])
           AND COALESCE(b.business_context, 'event_genix') = $2 AND NULLIF(b.linked_to, '') IS NULL`, params);
    const active = rows.filter(row => row.status !== 'cancelled');
    const previous = requestId && receipts.find(item => item.requestId === requestId);
    const repeat = previous || receipts.find(item => item.digest === digest && active.some(row => row.id === item.bookingId));
    if (repeat) {
        if (!rows.some(row => row.id === repeat.bookingId && row.visible)) {
            conflict('lead_booking_unavailable', 'Попереднє бронювання недоступне.');
        }
        if (repeat.digest !== digest) {
            conflict('lead_request_changed', 'Попереднє збереження завершено з іншими даними.', { bookingId: repeat.bookingId });
        }
        return { replayed: true, bookingId: repeat.bookingId };
    }
    requireActiveLead(lead);
    const activeIds = active.map(row => row.id).sort();
    if (active.some(row => !row.visible)) conflict('lead_booking_unavailable', 'Перевірте наявні бронювання ліда.');
    if ((activeIds.length || additionalFor != null) && (!Array.isArray(additionalFor)
        || JSON.stringify([...additionalFor].sort()) !== JSON.stringify(activeIds))) {
        conflict('lead_booking_exists', 'Список бронювань ліда змінився.', { bookingId: activeIds[0], activeIds });
    }
    if (booking.leadCustomerChoice === 'existing' && !booking.customerId) {
        conflict('lead_customer_choice_required', 'Оберіть клієнта або підтвердьте створення нової картки.');
    }
    const choices = await leadCustomerChoices(client, lead, context, booking.customer, user);
    const selected = resolveChoice(choices, booking.customerId, booking.leadCustomerChoice === 'new');
    if (selected) {
        const result = await client.query(
            `SELECT c.id, c.name, c.phone, c.instagram, c.child_name, c.child_birthday::text AS birthday,
                    EXISTS (
                        SELECT 1 FROM lead_interactions i WHERE i.lead_id = $3
                          AND i.details->>'customerId' = c.id::text
                          AND ((i.type = 'customer_link' AND i.details->>'mode' = 'created_new')
                            OR (i.type = 'booking_handoff' AND i.details->>'createdCustomer' = 'true'
                              AND i.details->>'businessContext' = $2))
                    ) AS created_here
             FROM customers c WHERE c.id = $1 AND COALESCE(c.business_context,'event_genix') = $2
              AND c.archived_at IS NULL FOR UPDATE`, [selected, context, lead.id]);
        if (!result.rowCount) conflict('lead_customer_changed', 'Клієнт недоступний.');
        if (booking.leadCustomerChoice === 'new' && !sameCreatedCustomer(result.rows[0], booking.customer)) {
            conflict('lead_customer_changed', 'Клієнта вже прив’язано в іншій вкладці. Перевірте вибір.');
        }
        booking.customerId = selected;
    } else if (!booking.customer?.name && lead.client_name) {
        booking.customer = { name: lead.client_name, phone: lead.phone, instagram: lead.instagram, source: 'lead' };
    }
    return { leadId: lead.id, businessContext: context, requestId, digest, userId: user.id, createdCustomer: !selected && Boolean(booking.customer?.name) };
}

async function recordLeadWrite(client, receipt, bookingId, customerId) {
    if (!receipt) return;
    const { leadId, userId, ...details } = receipt;
    await client.query(
        `INSERT INTO lead_interactions (lead_id, user_id, type, summary, details, created_at)
         VALUES ($1, $2, 'booking_handoff', $3, $4::jsonb, NOW())`,
        [leadId, userId, 'Створено бронювання ' + bookingId, JSON.stringify({ ...details, bookingId, customerId })]);
}

module.exports = {
    lockLead, requireActiveLead, leadCustomerChoices, resolveChoice, bookingReceipts, directIds,
    prepareLeadWrite, recordLeadWrite, conflict
};
