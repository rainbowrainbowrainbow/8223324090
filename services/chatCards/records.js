'use strict';

/**
 * Cards of CRM records in the chat: a booking, a customer or a product somebody shared, a room to clean, a request
 * to take and the question after an event. Spec: docs/specs/chat-record-cards.md. Access: docs/access-decisions/ACCESS-2026-12-29-chat-record-cards.md
 *
 * The message stores { recordCard: { kind } } and a neutral text. Which record it is stays in chat_record_cards;
 * what is on the card is read from the record for every viewer at the moment they ask.
 */
const { createLogger } = require('../../utils/logger');
const { resolveCapability } = require('../accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { canReadParkChatChannel, positiveId } = require('../parkChatAccess');
const { GROUP_RIGHTS, canOpenEventCard, holds, loadEventPeople } = require('./access');
const { loadEventBooking } = require('./eventData');
const { visibleCardSql } = require('./visibility');

const log = createLogger('ChatRecordCards');

// The only words of a card that the message itself holds: list, push, search and forwards show them.
const TEXTS = Object.freeze({
    booking: 'Картка бронювання', customer: 'Картка клієнта', product: 'Картка товару', cleaning: 'Потрібне прибирання', event_feedback: 'Як пройшло свято?'
});
const SHARED_KINDS = Object.freeze(['booking', 'customer', 'product']);
const MAX_CARDS_PER_REQUEST = 50;
const MAX_ANNOUNCED = 200;
// The minute job looks a little further back, so a slow minute loses nothing. A repeated notice only asks again.
const SWEEP_SECONDS = 150;

const CLOSED = Object.freeze({ state: 'closed' });

function database() {
    return require('../../db').pool;
}

const opensPage = (user, page) => resolveCapability(user, page, { type: 'page' }).allowed === true;

/** Old messages and numbers typed by hand may name a linked program; the card is about the whole event. */
async function loadMainBooking(db, id) {
    const booking = await loadEventBooking(db, String(id));
    return booking?.linked_to ? loadEventBooking(db, booking.linked_to) : booking;
}

const openBooking = {
    load: loadMainBooking,
    id: booking => booking.id,
    allowed: (db, user, booking) => canOpenEventCard(db, user, booking),
    async view(db, user, booking) {
        return require('./cards').eventView(db, user, booking);
    }
};

const openCustomer = {
    async load(db, id) {
        const customerId = positiveId(id);
        if (!customerId || customerId > 2147483647) return null;
        const { rows } = await db.query(
            `SELECT c.id, c.name, c.phone, c.archived_at,
                    COALESCE((SELECT string_agg(DISTINCT btrim(child.name), ', ') FROM customer_children child
                      WHERE child.customer_id = c.id AND NULLIF(btrim(child.name), '') IS NOT NULL), NULLIF(btrim(c.child_name), '')) AS children
               FROM customers c WHERE c.id = $1 AND COALESCE(c.business_context, $2) = $2`, [customerId, DEFAULT_BUSINESS_CONTEXT]);
        return rows[0] || null;
    },
    id: customer => String(customer.id),
    // The name is for people who work with customers, the phone only for those who may see contacts of an event.
    allowed: (_db, user) => opensPage(user, '/customers') || holds(user, GROUP_RIGHTS.contacts),
    view(_db, user, customer) {
        if (customer.archived_at) return { state: 'gone' };
        const fields = [
            { key: 'name', label: 'Клієнт', value: customer.name },
            { key: 'children', label: 'Діти', value: customer.children },
            ...(holds(user, GROUP_RIGHTS.contacts) ? [{ key: 'phone', label: 'Телефон', value: customer.phone }] : [])
        ].filter(field => field.value);
        return { state: 'active', fields, ...(opensPage(user, '/customers') ? { url: `/customers?open=${customer.id}` } : {}) };
    }
};

function priceText(product) {
    const { price } = require('../productPricing').mapProductPriceFields(product);
    if (price === null || !Number.isFinite(price) || (price === 0 && product.price_variant_note)) return '';
    const unit = product.is_per_child ? ' за дитину' : product.domain === 'kitchen' && product.serving_unit ? ` / ${product.serving_unit}` : '';
    return `${price.toLocaleString('uk-UA').replace(/\s/g, ' ')} ₴${unit}`;
}

const openProduct = {
    async load(db, id) {
        const { rows } = await db.query(
            `${require('../productPricing').buildProductPriceJoin()} WHERE p.id = $1 AND COALESCE(p.business_context, $2) = $2`,
            [String(id), DEFAULT_BUSINESS_CONTEXT]);
        return rows[0] || null;
    },
    id: product => product.id,
    // Every login already reads the price list (GET /api/products).
    allowed: () => true,
    view(_db, user, product) {
        if (product.is_active === false) return { state: 'gone' };
        const fields = [
            { key: 'name', label: 'Назва', value: product.name },
            { key: 'price', label: 'Ціна', value: priceText(product) },
            { key: 'duration', label: 'Тривалість', value: Number(product.duration) > 0 ? `${Number(product.duration)} хв` : '' },
            { key: 'age', label: 'Вік', value: product.age_range },
            { key: 'kids', label: 'Дітей', value: product.kids_capacity }
        ].filter(field => field.value);
        return { state: 'active', fields, ...(opensPage(user, '/programs') ? { url: `/programs?open=${encodeURIComponent(product.id)}` } : {}) };
    }
};

const RECORDS = Object.freeze({ booking: openBooking, customer: openCustomer, product: openProduct });

const validRecordId = id => ['string', 'number'].includes(typeof id) && String(id).trim() !== '' && String(id).length <= 64;

/**
 * What a person wants to share, or null when there is no such record for them: nobody shares what they cannot open.
 */
async function resolveShared(db, user, wanted) {
    const kind = wanted?.kind;
    if (!SHARED_KINDS.includes(kind) || !validRecordId(wanted.id)) return null;
    const record = await RECORDS[kind].load(db, wanted.id);
    if (!record || !await RECORDS[kind].allowed(db, user, record)) return null;
    return { kind, recordId: String(RECORDS[kind].id(record)), text: TEXTS[kind], metadata: { recordCard: { kind } } };
}

/** Called in the transaction that stores the message, so a message without its record never exists. */
async function storeCard(client, messageId, { kind, recordId, userIds = null }) {
    await client.query('INSERT INTO chat_record_cards (message_id, kind, record_id, limited) VALUES ($1, $2, $3, $4)',
        [messageId, kind, recordId, userIds !== null]);
    if (userIds) {
        await client.query('INSERT INTO chat_record_card_people (message_id, user_id) SELECT $1, * FROM unnest($2::int[])', [messageId, userIds]);
    }
}

/** A booking number in an ordinary text: the text stays, the card comes under it. */
async function attachBooking(db, { messageId, channelId, bookingId, actor }) {
    const shared = await resolveShared(db, actor, { kind: 'booking', id: bookingId });
    if (!shared) return false;
    const stored = await db.query(
        `WITH card AS (INSERT INTO chat_record_cards (message_id, kind, record_id) VALUES ($1, 'booking', $2)
            ON CONFLICT (message_id) DO NOTHING RETURNING message_id)
         UPDATE chat_messages message SET metadata = COALESCE(message.metadata, '{}'::jsonb) || $3::jsonb
           FROM card WHERE message.id = card.message_id`,
        [messageId, shared.recordId, JSON.stringify(shared.metadata)]);
    if (stored.rowCount) {
        require('../websocket').broadcastToChannel(channelId, 'chat:card-changed', { channelId: Number(channelId), messageId: Number(messageId) });
    }
    return stored.rowCount > 0;
}

/** Cards of messages this person can read right now. Messages from before the shared card name their booking themselves. */
async function loadOwnCards(db, user, messageIds) {
    const { rows } = await db.query(
        `SELECT message.id AS message_id, message.channel_id, COALESCE(card.kind, 'booking') AS kind,
                COALESCE(card.record_id, message.metadata->'bookingPreview'->>'id') AS record_id
           FROM chat_messages message LEFT JOIN chat_record_cards card ON card.message_id = message.id
          WHERE message.id = ANY($1::int[]) AND (card.message_id IS NOT NULL OR message.metadata->'bookingPreview'->>'id' IS NOT NULL)
            AND message.deleted_at IS NULL AND message.is_scheduled IS DISTINCT FROM TRUE
            AND (message.expires_at IS NULL OR message.expires_at > NOW()) AND ${visibleCardSql('message', '$2::int')}`,
        [messageIds, user.id]);
    const readable = new Map();
    for (const { channel_id: id } of rows) if (!readable.has(id)) readable.set(id, await canReadParkChatChannel(db, user, id));
    return rows.filter(row => readable.get(row.channel_id));
}

async function viewRecord(db, user, card, events) {
    if (card.kind === 'purchase_need') return require('../suppliers/chatCard').view(db, user, card);
    if (card.kind === 'cleaning') return require('./cleaning').viewCleaning(db, user, card, events);
    if (card.kind === 'request') return require('./requests').viewRequest(db, user, card);
    if (card.kind === 'event_feedback') return require('./eventFeedback').viewFeedback(db, user, card, events);
    if (card.kind === 'agent_work') return require('../agentWork/groupCard').viewAgentWork(db, user, card);
    const type = RECORDS[card.kind];
    const record = type && await type.load(db, card.record_id);
    if (!record) return CLOSED;
    if (card.kind === 'booking' && !events.has(record.id)) events.set(record.id, await loadEventPeople(db, record));
    const allowed = card.kind === 'booking' ? await canOpenEventCard(db, user, record, events.get(record.id)) : await type.allowed(db, user, record);
    // A missing record and a closed one look the same: the answer must not tell which it is.
    return allowed ? type.view(db, user, record) : CLOSED;
}

/** Cards for one viewer by message. A message they do not have is absent from the answer. */
async function viewRecords(db, user, rawIds) {
    const ids = [...new Set(rawIds.map(positiveId).filter(id => id && id <= 2147483647))].slice(0, MAX_CARDS_PER_REQUEST);
    if (!ids.length) return [];
    const events = new Map();
    const views = [];
    for (const card of await loadOwnCards(db, user, ids)) {
        views.push({ messageId: Number(card.message_id), kind: card.kind, ...await viewRecord(db, user, card, events) });
    }
    return views;
}

async function loadOwnCard(db, user, messageId) {
    const id = positiveId(messageId);
    return id && id <= 2147483647 ? (await loadOwnCards(db, user, [id]))[0] || null : null;
}

/** The event behind a booking card, for the sheet «Свято». */
async function loadRecordBooking(db, user, messageId) {
    const card = await loadOwnCard(db, user, messageId);
    const booking = card?.kind === 'booking' ? await loadMainBooking(db, card.record_id) : null;
    return booking && await canOpenEventCard(db, user, booking) ? booking : null;
}

/** Tells the people who have these cards to ask again. Only ids travel. */
async function announceMessages(db, where, params) {
    const { rows } = await db.query(
        `SELECT card.message_id, card.limited, message.channel_id FROM chat_record_cards card JOIN chat_messages message ON message.id = card.message_id
          WHERE message.deleted_at IS NULL AND (${where}) ORDER BY card.message_id DESC LIMIT ${MAX_ANNOUNCED}`, params);
    const { broadcastToChannel, sendToUser } = require('../websocket');
    for (const row of rows) {
        const payload = { channelId: Number(row.channel_id), messageId: Number(row.message_id) };
        if (!row.limited) { broadcastToChannel(row.channel_id, 'chat:card-changed', payload); continue; }
        const people = await db.query('SELECT user_id FROM chat_record_card_people WHERE message_id = $1', [row.message_id]);
        for (const person of people.rows) sendToUser(String(person.user_id), 'chat:card-changed', payload);
    }
}

/** A record was saved. The name of a customer is also on the cards of their events. */
async function announceRecord(kind, recordId, db = database()) {
    if (kind === 'customer' && !positiveId(recordId)) return;
    await announceMessages(db, kind === 'customer'
        ? `(card.kind = 'customer' AND card.record_id = $1::text)
            OR (card.kind = 'booking' AND card.record_id IN (SELECT b.id FROM bookings b WHERE b.customer_id = $1::int))`
        : kind === 'booking' ? "card.kind IN ($2, 'event_feedback') AND card.record_id = $1" : 'card.kind = $2 AND card.record_id = $1', kind === 'customer' ? [String(recordId)] : [String(recordId), kind]);
}

function announceRecordSoon(kind, recordId) {
    announceRecord(kind, recordId).catch(error => log.warn(`Record card refresh failed: ${error.message}`));
}

/** Router guard: a saved customer or product reaches its cards at once, whichever of the routes saved it. */
function announceSaved(kind) {
    return (req, res, next) => {
        const id = /^\/([^/]+)/.exec(req.path)?.[1];
        if (id && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
            res.once('finish', () => { if (res.statusCode < 300) announceRecordSoon(kind, decodeURIComponent(id)); });
        }
        next();
    };
}

/** Leads, bookings, the price list and merges save customers and products too: whatever changed lately is announced here. */
async function sweepRecords(db) {
    const { rows } = await db.query(
        `SELECT DISTINCT card.kind, card.record_id FROM chat_record_cards card
          WHERE (card.kind = 'customer' AND EXISTS (SELECT 1 FROM customers c WHERE c.id = CASE WHEN card.kind = 'customer' THEN card.record_id::int END AND c.updated_at > NOW() - make_interval(secs => $1)))
             OR (card.kind = 'product' AND (EXISTS (SELECT 1 FROM products p WHERE p.id = card.record_id AND p.updated_at > NOW() - make_interval(secs => $1))
                 OR EXISTS (SELECT 1 FROM price_rules pr WHERE pr.product_id = card.record_id AND pr.updated_at > NOW() - make_interval(secs => $1))))
          LIMIT 100`, [SWEEP_SECONDS]);
    for (const row of rows) await announceRecord(row.kind, row.record_id, db);
}

module.exports = {
    CLOSED, TEXTS, announceMessages, announceRecord, announceRecordSoon, announceSaved, attachBooking, loadOwnCard, loadRecordBooking,
    resolveShared, storeCard, sweepRecords, viewRecords
};
