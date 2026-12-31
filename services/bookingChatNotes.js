'use strict';

/**
 * «З чату» in a booking: a text or photos of a chat message, copied into an event.
 * Spec: docs/specs/booking-chat-notes.md. Who does what: docs/access-decisions/ACCESS-2026-12-31-booking-chat-notes.md
 *
 * Every question «may this person?» about an event is answered here, by the same rule as GET /api/bookings/detail/:id:
 * which bookings open, and who gets the free text of a booking (services/bookingFieldAccess.js).
 */
const { resolveCapability } = require('./accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const {
    buildTimelineBookingVisibilityScope, canViewTimelineBooking, usesParkInstructorAssignmentScope
} = require('./bookingVisibility');
const { albumPhotos, albumPlaceholder } = require('./chatAlbums');
const { TEXTS } = require('./chatCards/records');
const { canSeeCardMessage, limitedCardSql } = require('./chatCards/visibility');
const { loadForwardedSource } = require('./chatMessageMetadata');
const { normalizeChatUploadRequestPath } = require('./chatUploadStorage');
const { loadGameZoneResourceIds } = require('./gameZoneAccess');
const { positiveId } = require('./parkChatAccess');
const { canAccessTimelineContext, canViewTimelinePage } = require('./timelineContext');

const REMOVE_OTHERS_RIGHT = 'delete_booking';
const PHOTO_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const MAX_TARGETS = 30;
const MAX_QUERY = 100;
const ACTIVE_SQL = "LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) <> 'cancelled'";
// Written to the history when a part is cancelled and taken out of its banquet (by its button, by the form of the banquet):
// the only trace, because the membership is deleted. Leaving alive is another action and is not listed.
const LEFT_BANQUET_CANCELLED = Object.freeze(['banquet_activity_cancelled', 'banquet_group_activity_booking_cancelled']);
const MAX_NOTES = 300;
// Texts the CRM puts on a card: the card itself is read live and has nothing to copy.
const CARD_TEXTS = new Set(Object.values(TEXTS));

const refuse = (status, code, error) => ({ status, code, error });
const MESSAGE_GONE = refuse(404, 'message_not_found', 'Повідомлення вже немає або воно вам недоступне.');
const BOOKING_GONE = refuse(404, 'booking_not_found', 'Бронювання не знайдено.');

const validBookingId = value => (typeof value === 'string' && value.trim() && value.length <= 50 ? value.trim() : null);
const validId = value => { const id = positiveId(value); return id && id <= 2147483647 ? id : null; };
const holds = (user, right, type) => resolveCapability(user, right, { type }).allowed === true;

/** The comment of a booking may hold contacts of a customer, so only these people get it. A note is the same kind of text. */
const readsFreeText = user => holds(user, 'bookings.details.view', 'action') && holds(user, 'bookings.contacts.view', 'action');
/** Names of customers are searched and shown only to people who already work with them. */
const readsCustomers = user => holds(user, '/customers', 'page') && holds(user, 'bookings.contacts.view', 'action');

/**
 * Bookings of the Park whose card this person can open, out of those that match `where` (`b` is the booking).
 * The database narrows, canViewTimelineBooking decides, exactly as when the card is opened.
 */
async function openableBookings(db, user, { where, params, join = '', columns = '', tail = '', cancelledToo = false }) {
    if (!canAccessTimelineContext(user, DEFAULT_BUSINESS_CONTEXT)) return [];
    const assignedOnly = usesParkInstructorAssignmentScope(user, DEFAULT_BUSINESS_CONTEXT);
    if (assignedOnly && !canViewTimelinePage(user, DEFAULT_BUSINESS_CONTEXT)) return [];
    const actor = { ...user, gameZoneResourceIds: await loadGameZoneResourceIds(db, user, DEFAULT_BUSINESS_CONTEXT) };
    const values = [...params, DEFAULT_BUSINESS_CONTEXT];
    const context = `$${values.length}`;
    const scope = buildTimelineBookingVisibilityScope(actor, values, 'b', DEFAULT_BUSINESS_CONTEXT);
    const { rows } = await db.query(
        `SELECT b.id, b.linked_to, b.business_context, b.date, b.time, b.label, b.program_name, b.room, b.room_resource_id,
                b.line_id, b.second_animator, b.created_by, b.extra_data${columns}
           FROM bookings b ${join}
          WHERE b.business_context = ${context} AND ${cancelledToo ? 'TRUE' : ACTIVE_SQL} AND (${where}) ${scope} ${tail}`, values);
    return assignedOnly ? rows : rows.filter(row => canViewTimelineBooking(actor, row));
}

/** The main bookings among `ids` that open for this person, also through a linked copy (the second host). */
async function openableEvents(db, user, ids, { cancelledToo = false } = {}) {
    if (!ids.length) return new Map();
    const rows = await openableBookings(db, user, { where: 'COALESCE(b.linked_to, b.id) = ANY($1::text[])', params: [ids], cancelledToo });
    const events = new Map();
    for (const row of rows) {
        const id = row.linked_to || row.id;
        if (!events.has(id) || !row.linked_to) events.set(id, row);
    }
    return events;
}

/**
 * The parts of the events of these bookings: rows { event_id, id, cancelled }. The kitchen and the programme of one banquet
 * are separate records of one event. A part that was cancelled, also when it was taken out of the banquet for that, still
 * belongs to it: what people have added there must not vanish while the banquet goes on. A part that left and lives is
 * an event of its own.
 */
async function eventParts(db, bookingIds) {
    const { rows } = await db.query(
        `WITH main AS (SELECT DISTINCT COALESCE(b.linked_to, b.id) AS id FROM bookings b WHERE b.id = ANY($1::text[]) AND b.business_context = $2),
         banquet AS (
             SELECT main.id AS event_id, g.id AS group_id FROM main
               JOIN banquet_group_bookings own ON own.booking_id = main.id
               JOIN banquet_groups g ON g.id = own.group_id AND g.status <> 'cancelled' AND g.business_context = $2),
         part AS (
             SELECT id AS event_id, id, FALSE AS has_left FROM main
             UNION
             SELECT banquet.event_id, member.booking_id, FALSE FROM banquet JOIN banquet_group_bookings member ON member.group_id = banquet.group_id
             UNION
             SELECT banquet.event_id, past.data->>'booking_id', TRUE FROM banquet
               JOIN history past ON past.business_context = $2 AND past.action = ANY($3::text[]) AND past.data->>'group_id' = banquet.group_id
              WHERE NOT EXISTS (SELECT 1 FROM banquet_group_bookings member WHERE member.booking_id = past.data->>'booking_id'))
         SELECT part.event_id, part.id, NOT (${ACTIVE_SQL}) AS cancelled
           FROM part JOIN bookings b ON b.id = part.id AND b.business_context = $2
          WHERE NOT part.has_left OR NOT (${ACTIVE_SQL})`, [bookingIds, DEFAULT_BUSINESS_CONTEXT, LEFT_BANQUET_CANCELLED]);
    return rows;
}

/** Which of these parts this person may read. A cancelled record opens only a part that is cancelled itself, never a living one. */
async function readableParts(db, user, parts) {
    const ids = cancelled => parts.filter(part => part.cancelled === cancelled).map(part => part.id);
    const living = await openableEvents(db, user, ids(false));
    const cancelled = await openableEvents(db, user, ids(true), { cancelledToo: true });
    return new Set([...living.keys(), ...cancelled.keys()]);
}

/** The event a booking number belongs to: { id, parts } when its card opens for this person, else null. */
async function openEvent(db, user, rawId) {
    const id = validBookingId(rawId);
    if (!id) return null;
    const [own] = await openableBookings(db, user, { where: 'b.id = $1', params: [id] });
    if (!own) return null;
    const parts = await readableParts(db, user, await eventParts(db, [id]));
    const main = own.linked_to || own.id;
    return parts.has(main) ? { id: main, parts: [...parts] } : null;
}

/** Does an event with this booking open for this person? A cancelled booking has no card: its banquet answers for it. */
async function openHome(db, user, bookingId) {
    if (await openEvent(db, user, bookingId)) return true;
    const { rows } = await db.query(
        `SELECT member.booking_id AS id FROM bookings gone
           JOIN banquet_group_bookings member ON member.group_id = COALESCE(
                (SELECT own.group_id FROM banquet_group_bookings own WHERE own.booking_id = gone.id),
                (SELECT past.data->>'group_id' FROM history past
                  WHERE past.business_context = $2 AND past.action = ANY($3::text[]) AND past.data->>'booking_id' = gone.id ORDER BY past.id DESC LIMIT 1))
           JOIN bookings b ON b.id = member.booking_id AND ${ACTIVE_SQL}
          WHERE gone.id = $1 AND gone.business_context = $2 AND NOT (${ACTIVE_SQL.replaceAll('b.', 'gone.')})
          ORDER BY member.id`, [bookingId, DEFAULT_BUSINESS_CONTEXT, LEFT_BANQUET_CANCELLED]);
    for (const { id } of rows) if ((await openEvent(db, user, id))?.parts.includes(bookingId)) return true;
    return false;
}

/** Without the right to the free text a person gets only what they have added themselves. */
async function loadNotes(db, user, bookingIds) {
    if (!bookingIds.length) return [];
    const { rows } = await db.query(
        `SELECT note.id, note.booking_id, note.body, note.added_at, note.added_by_user_id,
                COALESCE(NULLIF(u.name, ''), u.username, '') AS added_by,
                COALESCE((SELECT json_agg(photo.id ORDER BY photo.position) FROM booking_chat_note_photos photo WHERE photo.note_id = note.id), '[]'::json) AS photos
           FROM booking_chat_notes note LEFT JOIN users u ON u.id = note.added_by_user_id
          WHERE note.booking_id = ANY($1::text[]) AND note.business_context = $2 AND note.removed_at IS NULL
            AND ($3::boolean OR note.added_by_user_id = $4)
          ORDER BY note.added_at DESC, note.id DESC LIMIT ${MAX_NOTES}`, [bookingIds, DEFAULT_BUSINESS_CONTEXT, readsFreeText(user), user.id]);
    const removesOthers = holds(user, REMOVE_OTHERS_RIGHT, 'action');
    // The newest are kept when there are too many, and shown in the order they were added.
    return rows.reverse().map(row => ({
        id: Number(row.id), bookingId: row.booking_id, text: row.body, addedBy: row.added_by, addedAt: row.added_at,
        photos: row.photos.map(Number), canRemove: removesOthers || Number(row.added_by_user_id) === Number(user.id)
    }));
}

/** Notes of one event, or null when its card does not open for this person. */
async function listBookingNotes(db, user, bookingId) {
    const event = await openEvent(db, user, bookingId);
    return event && loadNotes(db, user, event.parts);
}

/** Notes of all events of a customer, newest event first. Notes of a cancelled part stand under its banquet. */
async function listCustomerNotes(db, user, rawCustomerId) {
    const customerId = validId(rawCustomerId);
    if (!customerId || !holds(user, '/customers', 'page')) return [];
    const { rows: bookings } = await db.query(
        `SELECT b.id FROM bookings b WHERE b.customer_id = $1 AND b.business_context = $2 AND b.linked_to IS NULL AND ${ACTIVE_SQL}`, [customerId, DEFAULT_BUSINESS_CONTEXT]);
    const parts = (await eventParts(db, bookings.map(row => row.id))).filter(part => part.cancelled || part.id === part.event_id);
    const { rows: noted } = await db.query(
        'SELECT DISTINCT booking_id AS id FROM booking_chat_notes WHERE booking_id = ANY($1::text[]) AND removed_at IS NULL', [parts.map(part => part.id)]);
    const withNotes = new Set(noted.map(row => row.id));
    const wanted = parts.filter(part => withNotes.has(part.id));
    const headings = await openableEvents(db, user, wanted.map(part => part.event_id));
    const readable = await readableParts(db, user, wanted);
    const notes = await loadNotes(db, user, [...readable]);
    // Two parts of one banquet may both lead to the same cancelled one: it is shown once.
    const home = new Map();
    for (const part of wanted) if (headings.has(part.event_id) && !home.has(part.id)) home.set(part.id, part.event_id);
    return [...headings].map(([id, booking]) => ({ ...describeBooking(booking), id, notes: notes.filter(note => home.get(note.bookingId) === id) }))
        .filter(event => event.notes.length)
        .sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
}

const describeBooking = row => ({
    id: row.id, date: String(row.date || '').slice(0, 10), time: String(row.time || '').slice(0, 5),
    title: row.program_name || row.label || '', room: row.room || ''
});

/** The event of the chat a message was written in, or null. */
async function chatEventOf(db, user, message) {
    const { rows: [channel] } = await db.query(
        `SELECT COALESCE(NULLIF(btrim(linked_booking_id::text), ''), CASE WHEN linked_entity_type = 'booking' THEN linked_entity_id::text END) AS booking_id
           FROM chat_channels WHERE id = $1`, [message.channel_id]);
    const id = channel?.booking_id;
    const events = id ? await openableEvents(db, user, [id]) : new Map();
    return events.get(id) || null;
}

const kyivToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date());

/**
 * Where a message can go: the event of its chat and the nearest others, or everything the search has found.
 */
async function listTargets(db, user, { messageId, query = '' }) {
    const message = await loadSource(db, user, messageId);
    if (!message) return MESSAGE_GONE;
    const text = String(query).trim().slice(0, MAX_QUERY);
    const customers = readsCustomers(user);
    const params = [kyivToday()];
    let where = 'b.linked_to IS NULL AND ';
    if (text) {
        params.push(`%${text.replace(/[\\%_]/g, '\\$&')}%`);
        const fields = ['b.id', 'b.label', 'b.program_name', 'b.room', ...(customers ? ['b.group_name', 'customer.name', 'customer.child_name'] : [])];
        const day = /^(\d{1,2})[.\s/](\d{1,2})$/.exec(text);
        if (day) params.push(`%-${day[2].padStart(2, '0')}-${day[1].padStart(2, '0')}`);
        where += `(${fields.map(field => `${field} ILIKE $2`).join(' OR ')}${day ? ' OR b.date LIKE $3' : ''})`;
    } else where += 'b.date >= ($1::text::date - 1)::text';
    const rows = await openableBookings(db, user, {
        where, params,
        join: customers ? 'LEFT JOIN customers customer ON customer.id = b.customer_id AND customer.business_context = b.business_context' : '',
        columns: customers ? ', customer.name AS customer_name' : '',
        tail: `ORDER BY (b.date < $1::text), CASE WHEN b.date >= $1::text THEN b.date END, b.date DESC, b.time, b.id LIMIT ${MAX_TARGETS}`
    });
    const target = row => ({ ...describeBooking(row), ...(row.customer_name ? { customer: row.customer_name } : {}) });
    const own = text ? null : await chatEventOf(db, user, message);
    const ownId = own && (own.linked_to || own.id);
    // The found row of the same event also carries the name of the customer.
    const event = own && { ...target(rows.find(row => row.id === ownId) || own), id: ownId };
    return { status: 200, event, bookings: rows.filter(row => row.id !== ownId).map(target) };
}

/** The live message, when this person reads it in its chat now. */
async function loadSource(db, user, rawId) {
    const id = validId(rawId);
    if (!id) return null;
    const message = await loadForwardedSource(db, user, id, async messageId => (await db.query('SELECT * FROM chat_messages WHERE id = $1', [messageId])).rows[0] || null);
    return message && await canSeeCardMessage(db, user.id, message.id) ? message : null;
}

/** What of a message goes into a booking: { text, photoKeys }, or a refusal with a reason to show. */
async function readContent(db, message) {
    const { rows: [facts] } = await db.query(
        `SELECT (${limitedCardSql('message.id')} OR ${limitedCardSql('message.thread_root_id')}) AS limited,
                (message.is_bot IS TRUE OR author.id IS NULL OR author.username = 'system') AS automatic
           FROM chat_messages message LEFT JOIN users author ON author.id = message.user_id WHERE message.id = $1`, [message.id]);
    if (!facts) return MESSAGE_GONE;
    if (facts.limited) return refuse(409, 'message_limited', 'Це повідомлення бачать не всі, тому в бронювання його додати не можна.');
    if (message.expires_at) return refuse(409, 'message_disappears', 'Це повідомлення зникне саме, тому в бронювання його додати не можна.');
    const metadata = message.metadata || {};
    const type = message.content_type || 'text';
    const text = String(message.content || '').trim();
    if (facts.automatic || (metadata.recordCard && CARD_TEXTS.has(text))) {
        return refuse(409, 'message_automatic', 'Додати можна лише те, що написала людина. Це картка або повідомлення CRM.');
    }
    if (type === 'text' && !metadata.file && text) return { text, photoKeys: [] };
    if (type !== 'image') return refuse(409, 'message_kind', 'У бронювання можна додати лише текст або фото.');
    const album = albumPhotos(metadata);
    const photoKeys = (album.length ? album : [metadata.file]).map(photo => normalizeChatUploadRequestPath(photo?.storageKey || photo?.storagePath || photo?.url));
    return { text: text === albumPlaceholder(1) || text === albumPlaceholder(photoKeys.length) ? '' : text, photoKeys };
}

/**
 * Copies a message into an event. The same message is kept once per event: a second press answers `added: false`.
 * The person must read the message in its chat and be able to open the booking.
 */
async function addNote(db, user, { messageId, bookingId }) {
    const message = await loadSource(db, user, messageId);
    if (!message) return MESSAGE_GONE;
    const event = await openEvent(db, user, bookingId);
    if (!event) return BOOKING_GONE;
    const content = await readContent(db, message);
    if (content.error) return content;
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        // Deleting the message waits for this copy, or is seen here. So does a second press, whichever part of the event it names.
        const live = await client.query('SELECT id FROM chat_messages WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE', [message.id]);
        if (!live.rows[0]) { await client.query('ROLLBACK'); return MESSAGE_GONE; }
        const { rows: [existing] } = await client.query(
            'SELECT id FROM booking_chat_notes WHERE booking_id = ANY($1::text[]) AND source_message_id = $2 AND removed_at IS NULL LIMIT 1', [event.parts, message.id]);
        if (existing) { await client.query('ROLLBACK'); return { status: 200, added: false, noteId: Number(existing.id), bookingId: event.id }; }
        const stored = await client.query(
            `INSERT INTO booking_chat_notes (business_context, booking_id, source_message_id, body, added_by_user_id)
             SELECT b.business_context, b.id, $2, $3, $4 FROM bookings b WHERE b.id = $1 AND b.business_context = $5 RETURNING id`,
            [event.id, message.id, content.text, user.id, DEFAULT_BUSINESS_CONTEXT]);
        if (!stored.rows[0]) { await client.query('ROLLBACK'); return BOOKING_GONE; }
        const noteId = Number(stored.rows[0].id);
        if (content.photoKeys.length) {
            // Only photos that belong to this very message: an address in its metadata proves nothing.
            const copied = await client.query(
                `INSERT INTO booking_chat_note_photos (note_id, position, content_type, file_size, data)
                 SELECT $1, wanted.position, blob.content_type, blob.file_size, blob.data
                   FROM unnest($2::text[]) WITH ORDINALITY AS wanted(storage_key, position)
                   JOIN chat_upload_blobs blob ON blob.storage_key = wanted.storage_key
                  WHERE blob.message_id = $3 AND blob.channel_id = $4 AND blob.content_type = ANY($5::text[])`,
                [noteId, content.photoKeys, message.id, message.channel_id, PHOTO_TYPES]);
            if (copied.rowCount !== content.photoKeys.length) {
                await client.query('ROLLBACK');
                return refuse(409, 'photo_unavailable', 'Це фото більше не можна додати.');
            }
        }
        await client.query('COMMIT');
        return { status: 201, added: true, noteId, bookingId: event.id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/** The note when its event opens for this person, else null. */
async function openNote(db, user, noteId) {
    const id = validId(noteId);
    if (!id) return null;
    const { rows: [note] } = await db.query('SELECT id, booking_id, added_by_user_id FROM booking_chat_notes WHERE id = $1 AND removed_at IS NULL', [id]);
    const theirs = note && (readsFreeText(user) || Number(note.added_by_user_id) === Number(user.id));
    return theirs && await openHome(db, user, note.booking_id) ? note : null;
}

/** Whoever added a note may take it back; notes of others, only people who may delete a booking. */
async function removeNote(db, user, noteId) {
    const note = await openNote(db, user, noteId);
    if (!note) return refuse(404, 'note_not_found', 'Нотатки вже немає.');
    if (Number(note.added_by_user_id) !== Number(user.id) && !holds(user, REMOVE_OTHERS_RIGHT, 'action')) {
        return refuse(403, 'note_not_yours', 'Прибрати може той, хто додав, або керівник.');
    }
    await db.query('UPDATE booking_chat_notes SET removed_at = NOW(), removed_by_user_id = $2 WHERE id = $1 AND removed_at IS NULL', [note.id, user.id]);
    return { status: 200, removed: true };
}

/** The bytes of one photo, or null. */
async function loadPhoto(db, user, photoId) {
    const id = validId(photoId);
    if (!id) return null;
    const { rows: [photo] } = await db.query('SELECT note_id FROM booking_chat_note_photos WHERE id = $1', [id]);
    if (!photo || !await openNote(db, user, photo.note_id)) return null;
    return (await db.query('SELECT content_type, data FROM booking_chat_note_photos WHERE id = $1', [id])).rows[0] || null;
}

module.exports = { addNote, listBookingNotes, listCustomerNotes, listTargets, loadPhoto, removeNote };
