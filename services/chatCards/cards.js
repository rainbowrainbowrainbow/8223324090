'use strict';

/**
 * Shared event cards in the chat. Spec: docs/specs/chat-booking-card.md
 *
 * A message stores { card: { id, kind } } and a neutral text. The card row keeps what changed, and every
 * viewer gets the fields the server cuts for them at the moment they ask.
 */
const crypto = require('node:crypto');
const { createLogger } = require('../../utils/logger');
const generalChat = require('../../config/businessGeneralChat');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { canReadParkChatBooking, canReadParkChatChannel, positiveId } = require('../parkChatAccess');
const { FIELDS, FOLLOW_ALL_RIGHT, GROUP_RIGHTS, allowedFields, canOpenEventCard, holds, isOnDuty, loadEventPeople } = require('./access');
const { PERSONAL_RULE_CODES } = require('./personal');
const { EVENT_TIMES_SQL, describeChange, isCancelled, isOver, isQaBooking, loadEventBooking, loadEventTexts, trackedSnapshot } = require('./eventData');

const { ARCHIVE_RULE, archivePastEventChats, countDueChannels } = require('../eventChatArchive');

const log = createLogger('ChatEventCards');

const KINDS = Object.freeze({
    booking_change: { rule: 'chat_card_booking_changed', text: 'Зміна у святі' },
    kitchen_ready: { rule: 'chat_card_kitchen_ready', text: 'Кухня готова' }
});
const UNSEEN_RULE = 'chat_card_unseen_task';
// Only the server writes these: a hand-made one must not look like a change made by a manager.
const SERVER_ONLY_EVENTS = Object.freeze(['booking.card_changed', 'booking.kitchen_ready']);
const RULE_CODES = Object.freeze([KINDS.booking_change.rule, UNSEEN_RULE, KINDS.kitchen_ready.rule, 'chat_card_cleaning', 'chat_card_feedback', ARCHIVE_RULE, ...PERSONAL_RULE_CODES]);
const MERGE_WINDOW_MS = 30 * 60_000;
const RESYNC_MINUTES = 5;
const HOUR_MS = 3_600_000;
const MAX_CARDS_PER_REQUEST = 50;
const ACTIVE_TASK = "task.archived_at IS NULL AND LOWER(COALESCE(task.status, 'todo')) NOT IN ('done', 'completed', 'complete', 'cancelled', 'canceled', 'archived')";

function database() {
    return require('../../db').pool;
}

/** When an unseen change becomes a task: 2 hours; 30 minutes on the last day; at once in the last 2 hours. */
function dueAt(changedAt, startsAt) {
    const changed = new Date(changedAt).getTime();
    const left = startsAt ? new Date(startsAt).getTime() - changed : Infinity;
    if (left < 2 * HOUR_MS) return new Date(changed);
    return new Date(changed + (left < 24 * HOUR_MS ? HOUR_MS / 2 : 2 * HOUR_MS));
}

/**
 * Called inside the booking transaction. Publishes its own event, so `booking.changed`, its rules and Telegram
 * stay as they are. The row comparison is exact; names are resolved later.
 * Every login can read the event queue, so the event only names a row of chat_event_changes, which nothing but
 * this file reads. While the card is switched off nothing is stored at all.
 */
async function queueBookingCardChange(client, before, after, actor) {
    if (before?.status !== 'confirmed' || after?.status !== 'confirmed' || after.linked_to || after.skip_notification
        || after.business_context !== DEFAULT_BUSINESS_CONTEXT || isQaBooking(after)) return;
    const [left, right] = [trackedSnapshot(before), trackedSnapshot(after)];
    if (JSON.stringify(left) === JSON.stringify(right)) return;
    if (!await isRuleActive(client, KINDS.booking_change.rule)) return;
    const stored = await client.query(
        `INSERT INTO chat_event_changes (booking_id, before, after, changed_by_user_id, changed_at) VALUES ($1, $2, $3, $4, clock_timestamp()) RETURNING id`,
        [after.id, JSON.stringify(left), JSON.stringify(right), positiveId(actor?.id)]);
    await require('../eventBus').publishInTransaction(client, 'booking.card_changed', {
        booking_id: after.id, business_context: after.business_context, change_id: Number(stored.rows[0].id)
    }, 'booking', after.id, `booking_card_changed_${after.id}_${crypto.randomUUID()}`);
}

async function inTransaction(db, work) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

const lockBooking = (client, bookingId) => client.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`chat-event-card:${bookingId}`]);

const closeCard = (client, cardId, reason) => client.query(
    'UPDATE chat_event_cards SET closed_at = NOW(), close_reason = $2 WHERE id = $1 AND closed_at IS NULL', [cardId, reason]);

const openCard = async (client, bookingId, kind, servingTime = '') => (await client.query(
    `SELECT * FROM chat_event_cards WHERE booking_id = $1 AND kind = $2 AND serving_time = $3 AND closed_at IS NULL FOR UPDATE`,
    [bookingId, kind, servingTime])).rows[0] || null;

/** Older differences first; a field that is back to its first value disappears. */
function mergeChanges(older, newer) {
    const merged = { ...older };
    for (const [key, change] of Object.entries(newer)) {
        merged[key] = { before: older[key] ? older[key].before : change.before, after: change.after };
    }
    return Object.fromEntries(Object.entries(merged).filter(([, change]) => change.before !== change.after));
}

/** Rule action for `booking.card_changed`. Safe to repeat: one event is applied to the cards once. */
async function applyBookingChange(payload, event, deps = {}) {
    const db = deps.db || database();
    const eventKey = `queue:${event.id}`;
    const touched = await inTransaction(db, async client => {
        await lockBooking(client, payload.booking_id);
        const applied = await client.query('SELECT id FROM chat_event_cards WHERE booking_id = $1 AND $2 = ANY(event_keys)',
            [payload.booking_id, eventKey]);
        if (applied.rows[0]) return [applied.rows[0].id];
        // Events of quick saves arrive in any order, so the first of them takes every waiting change of the event and
        // the rest find nothing. The saves lock the booking row, so ids follow their real order. The rows leave in the
        // transaction that writes the card: a failed attempt finds them again.
        const waiting = (await client.query('DELETE FROM chat_event_changes WHERE booking_id = $1 RETURNING *', [payload.booking_id])).rows
            .sort((a, b) => Number(a.id) - Number(b.id));
        if (!waiting.length) return [];
        const last = waiting.at(-1);
        const booking = await loadEventBooking(client, payload.booking_id);
        if (isCancelled(booking) || isQaBooking(booking) || isOver(booking)) return [];
        const change = await describeChange(client, waiting[0].before, last.after);
        const current = await openCard(client, booking.id, 'booking_change');
        const changedAt = new Date(last.changed_at);
        const unseen = current && (await client.query(
            'SELECT 1 FROM chat_event_card_people WHERE card_id = $1 AND required AND seen_at IS NULL LIMIT 1', [current.id])).rows.length > 0;
        const recent = current && changedAt - new Date(current.changed_at) < MERGE_WINDOW_MS;
        const base = current && (recent || unseen) ? current.changes : {};
        const changes = mergeChanges(base, change);
        const visible = Object.keys(changes).length > 0;
        const author = positiveId(last.changed_by_user_id);
        const due = dueAt(changedAt, booking.starts_at);
        if (current && (!visible || recent)) {
            await client.query(
                `UPDATE chat_event_cards SET changes = $2, revision = revision + 1, changed_at = $3, due_at = $4,
                        changed_by_user_id = $5, event_keys = array_append(event_keys, $6)
                  WHERE id = $1`,
                [current.id, JSON.stringify(changes), changedAt, due, author, eventKey]);
            await client.query('UPDATE chat_event_card_people SET seen_at = NULL WHERE card_id = $1', [current.id]);
            if (!visible) await closeCard(client, current.id, 'reverted');
            return [current.id];
        }
        if (!visible) return [];
        if (current) await closeCard(client, current.id, 'superseded');
        const created = await client.query(
            `INSERT INTO chat_event_cards (booking_id, kind, changes, changed_by_user_id, changed_at, due_at, event_keys)
             VALUES ($1, 'booking_change', $2, $3, $4, $5, ARRAY[$6]) RETURNING id`,
            [booking.id, JSON.stringify(changes), author, changedAt, due, eventKey]);
        return [created.rows[0].id, ...(current ? [current.id] : [])];
    });
    if (touched.length) await deliverCard(touched[0], deps);
    for (const id of touched) await announceCard(db, id);
}

/** Rule action for `booking.kitchen_ready`. The state itself lives in kitchen_ready_marks. */
async function applyKitchenReady(payload, event, deps = {}) {
    const db = deps.db || database();
    const touched = await inTransaction(db, async client => {
        await lockBooking(client, payload.booking_id);
        const booking = await loadEventBooking(client, payload.booking_id);
        if (isCancelled(booking) || isQaBooking(booking)) return [];
        const mark = (await client.query(
            'SELECT id, serving_time FROM kitchen_ready_marks WHERE id = $1 AND booking_id = $2 AND ready_at IS NOT NULL',
            [positiveId(payload.mark_id), booking.id])).rows[0];
        // Taken back, or the dishes changed, before the card was made.
        const { loadServings } = require('./kitchenReady');
        if (!mark || !(await loadServings(client, [booking])).find(serving => serving.time === mark.serving_time)?.readyAt) return [];
        const current = await openCard(client, booking.id, 'kitchen_ready', mark.serving_time);
        // The card remembers the press it was made for (changed_at). The same press again, from a repeated event, finds its
        // card and sends only what was not sent; a press after «Ще не готово» gets a new card, so it rings again.
        const told = current && (await client.query(
            'SELECT 1 FROM chat_event_cards card JOIN kitchen_ready_marks mark ON mark.id = $2 WHERE card.id = $1 AND card.changed_at >= mark.ready_at',
            [current.id, mark.id])).rows[0];
        if (told) return [current.id];
        if (current) await closeCard(client, current.id, 'superseded');
        const created = await client.query(
            `INSERT INTO chat_event_cards (booking_id, kind, serving_time, changed_by_user_id, changed_at, event_keys)
             SELECT $1, 'kitchen_ready', mark.serving_time, mark.ready_by_user_id, mark.ready_at, ARRAY[$3] FROM kitchen_ready_marks mark
              WHERE mark.id = $2 RETURNING id`,
            [booking.id, mark.id, `queue:${event.id}`]);
        return [created.rows[0].id, ...(current ? [current.id] : [])];
    });
    if (touched.length) await deliverCard(touched[0], deps);
    for (const id of touched) await announceCard(db, id);
}

async function runCardAction(action, payload, event) {
    const apply = { booking_change: applyBookingChange, kitchen_ready: applyKitchenReady }[action.card];
    if (!apply) throw new Error(`Unknown event card: ${action.card}`);
    try {
        await apply(payload, event);
    } catch (error) {
        // The queue shows this text to every login, and a database message may quote a value of the event.
        throw new Error(`Event card failed: ${error.code || error.name}${error.table ? ` in ${error.table}` : ''}`);
    }
}

/** The active chat of an event, or null. Never created here: the manager decides whether there is one. */
async function findEventChannelId(db, bookingId) {
    const result = await db.query(
        `SELECT id FROM chat_channels WHERE COALESCE(is_archived, false) = false
            AND (linked_booking_id = $1 OR (linked_entity_type = 'booking' AND $1 IN (linked_entity_id::text, linked_entity_key)))
          ORDER BY (linked_booking_id = $1) DESC NULLS LAST, id LIMIT 1`, [bookingId]);
    return result.rows[0] ? Number(result.rows[0].id) : null;
}

async function findGeneralChannelId(db) {
    if (generalChat.BUSINESS_GENERAL_CHAT_ENABLED !== true) return null;
    const result = await db.query(
        `SELECT id FROM chat_channels WHERE linked_entity_type = $1 AND linked_entity_key = $2 AND COALESCE(is_archived, false) = false
          ORDER BY id LIMIT 1`, [generalChat.LINKED_ENTITY_TYPE, DEFAULT_BUSINESS_CONTEXT]);
    return result.rows[0] ? Number(result.rows[0].id) : null;
}

async function memberIds(db, channelId) {
    if (!channelId) return new Set();
    const result = await db.query('SELECT user_id FROM chat_channel_members WHERE channel_id = $1', [channelId]);
    return new Set(result.rows.map(row => Number(row.user_id)));
}

/** Does this card say anything to this person? Nobody is asked to look at a change they may not see. */
function concerns(card, user) {
    if (card.kind === 'kitchen_ready') return holds(user, GROUP_RIGHTS.program);
    return allowedFields(user).some(field => Object.hasOwn(card.changes, field.key));
}

/** Who gets the card in the event chat, who in the general one, and who must press «Бачив». */
async function planAudience(db, card, booking) {
    const participants = await require('../parkWorkModuleAccess').loadParkWorkParticipants(db, 'chat');
    const [eventChannelId, generalChannelId, people] = await Promise.all([
        findEventChannelId(db, booking.id), findGeneralChannelId(db), loadEventPeople(db, booking)
    ]);
    const [eventMembers, generalMembers] = await Promise.all([memberIds(db, eventChannelId), memberIds(db, generalChannelId)]);
    const author = Number(card.changed_by_user_id) || null;
    // Without an event chat there is no other place where a person who follows every event would learn about it.
    const follows = (id, user) => id === author || (!eventChannelId && holds(user, FOLLOW_ALL_RIGHT));
    const audience = new Map();
    for (const [id, user] of participants) {
        const duty = isOnDuty(people, id);
        if (!duty && !follows(id, user)) continue;
        if (!concerns(card, user) || !await canOpenEventCard(db, user, booking, people)) continue;
        const inEvent = eventMembers.has(id) && await canReadParkChatChannel(db, user, eventChannelId);
        if (!inEvent && !generalMembers.has(id)) continue;
        audience.set(id, { inGeneral: !inEvent, required: card.kind === 'booking_change' && duty && id !== author });
    }
    return { eventChannelId, generalChannelId, audience };
}

/**
 * Posts the missing messages of an open card and brings its people up to date. May be repeated: a message is
 * keyed, and a person who joins the shift later finds the card without a new message for everybody.
 */
async function deliverCard(cardId, deps = {}) {
    const db = deps.db || database();
    const sendBotMessage = deps.sendBotMessage || require('../chatService').sendBotMessage;
    const fanOut = deps.fanOut || require('../chatMessageFanout').fanOutChatMessage;
    const card = (await db.query('SELECT * FROM chat_event_cards WHERE id = $1 AND closed_at IS NULL', [cardId])).rows[0];
    const booking = card && await loadEventBooking(db, card.booking_id);
    if (!card || isCancelled(booking)) return;
    const { eventChannelId, generalChannelId, audience } = await planAudience(db, card, booking);
    const known = (await db.query('SELECT channel_id FROM chat_event_card_messages WHERE card_id = $1', [cardId])).rows
        .map(row => Number(row.channel_id));
    const generalIds = [...audience].filter(([, person]) => person.inGeneral).map(([id]) => id);

    // Nobody is reminded of a ready dish in any other way, so this card rings for its people. They are the same as in kitchenCallSql.
    const calls = card.kind === 'kitchen_ready';
    const calledIn = limited => [...audience].filter(([id, person]) => person.inGeneral === limited && id !== Number(card.changed_by_user_id)).map(([id]) => id);

    const savePeople = async client => {
        const ids = [...audience.keys()];
        await client.query(
            `INSERT INTO chat_event_card_people AS person (card_id, user_id, in_general, required)
             SELECT $1, * FROM unnest($2::int[], $3::boolean[], $4::boolean[])
             ON CONFLICT (card_id, user_id) DO UPDATE SET required = EXCLUDED.required, in_general = person.in_general OR EXCLUDED.in_general`,
            [cardId, ids, ids.map(id => audience.get(id).inGeneral), ids.map(id => audience.get(id).required)]);
        // Somebody taken off the shift or the event no longer has to look.
        await client.query('UPDATE chat_event_card_people SET required = false WHERE card_id = $1 AND required AND NOT (user_id = ANY($2::int[]))',
            [cardId, ids]);
    };
    const post = async (channelId, limited) => {
        const message = await sendBotMessage(channelId, KINDS[card.kind].text, {
            contentType: 'system', metadata: { card: { id: Number(card.id), kind: card.kind } }, clientMessageId: `event-card:${card.id}`,
            withStored: async (client, row) => {
                await savePeople(client);
                await client.query('INSERT INTO chat_event_card_messages (message_id, card_id, channel_id, limited) VALUES ($1, $2, $3, $4)',
                    [row.id, cardId, channelId, limited]);
            }
        });
        if (!message.duplicate) {
            // Nobody is the sender: the account the bot writes with may belong to a person who needs the push.
            await fanOut({ via: 'card', channelId, message, senderId: 0, ...(limited ? { onlyUserIds: generalIds } : {}), ...(calls ? { callUserIds: calledIn(limited) } : {}) });
        }
    };
    if (eventChannelId && !known.includes(eventChannelId)) await post(eventChannelId, false);
    if (generalChannelId && generalIds.length && !known.includes(generalChannelId)) await post(generalChannelId, true);
    await savePeople(db);
    await db.query('UPDATE chat_event_cards SET synced_at = NOW() WHERE id = $1', [cardId]);
}

/** Tells open pages to ask for the card again. Only ids travel. */
async function announceCard(db, cardId) {
    const { broadcastToChannel, sendToUser } = require('../websocket');
    const messages = await db.query('SELECT channel_id, limited FROM chat_event_card_messages WHERE card_id = $1', [cardId]);
    for (const { channel_id: channelId, limited } of messages.rows) {
        const payload = { channelId: Number(channelId), cardId: Number(cardId) };
        if (!limited) { broadcastToChannel(channelId, 'chat:card-changed', payload); continue; }
        const people = await db.query('SELECT user_id FROM chat_event_card_people WHERE card_id = $1 AND in_general', [cardId]);
        for (const row of people.rows) sendToUser(String(row.user_id), 'chat:card-changed', payload);
    }
}

/** A booking was saved or cancelled: its cards and the header of its chat are asked for again. */
async function announceBooking(bookingId, db = database()) {
    const channelId = await findEventChannelId(db, bookingId);
    if (channelId) require('../websocket').broadcastToChannel(channelId, 'chat:card-changed', { channelId, event: true });
    const cards = await db.query('SELECT id FROM chat_event_cards WHERE booking_id = $1 AND closed_at IS NULL', [bookingId]);
    for (const card of cards.rows) await announceCard(db, card.id);
    await require('./records').announceRecord('booking', bookingId, db);
}

function announceBookingSoon(bookingId) {
    announceBooking(String(bookingId)).catch(error => log.warn(`Event card refresh failed: ${error.message}`));
}

const cut = (user, texts) => allowedFields(user).filter(field => texts[field.key])
    .map(({ key, label }) => ({ key, label, value: texts[key] }));

/** The whole event for one viewer, or a state without data. The caller has checked canOpenEventCard. */
async function eventView(db, user, booking) {
    if (isCancelled(booking)) return { state: 'cancelled' };
    const { listServings } = require('./kitchenReady');
    const canOpenBooking = await canReadParkChatBooking(db, user, booking.id);
    return {
        state: 'active',
        fields: cut(user, await loadEventTexts(db, booking)),
        servings: await listServings(db, user, booking),
        ...(canOpenBooking ? { url: `/?${new URLSearchParams({ date: String(booking.date).slice(0, 10), open: 'booking-details', booking: booking.id })}` } : {})
    };
}

/** The event of a chat, for whoever reads this chat and may open the card. */
async function loadChannelBooking(db, user, channelId) {
    const id = positiveId(channelId);
    if (!id || !await canReadParkChatChannel(db, user, id)) return null;
    const channel = (await db.query(
        `SELECT COALESCE(linked_booking_id::text, CASE WHEN linked_entity_type = 'booking' THEN COALESCE(linked_entity_id::text, linked_entity_key) END) AS booking_id
           FROM chat_channels WHERE id = $1`, [id])).rows[0];
    const booking = channel?.booking_id ? await loadEventBooking(db, channel.booking_id) : null;
    return booking && await canOpenEventCard(db, user, booking) ? booking : null;
}

/** The header of an event chat, or null. */
async function viewChannelEvent(db, user, channelId) {
    const booking = await loadChannelBooking(db, user, channelId);
    return booking ? eventView(db, user, booking) : null;
}

/** Cards of `ids` this person has a message of, with their bookings. */
async function loadOwnCards(db, user, ids) {
    const result = await db.query(
        `SELECT card.*, author.name AS author_name, message.channel_id, message.limited, person.in_general, person.required, person.seen_at
           FROM chat_event_cards card
           JOIN chat_event_card_messages message ON message.card_id = card.id
           LEFT JOIN users author ON author.id = card.changed_by_user_id
           LEFT JOIN chat_event_card_people person ON person.card_id = card.id AND person.user_id = $2
          WHERE card.id = ANY($1::bigint[])`, [ids, user.id]);
    const own = new Map();
    const readable = new Map();
    for (const row of result.rows) {
        if (own.has(Number(row.id)) || (row.limited && row.in_general !== true)) continue;
        if (!readable.has(row.channel_id)) readable.set(row.channel_id, await canReadParkChatChannel(db, user, row.channel_id));
        if (readable.get(row.channel_id)) own.set(Number(row.id), row);
    }
    return own;
}

async function describePeople(db, user, card) {
    const { rows } = await db.query(
        `SELECT person.user_id, COALESCE(NULLIF(u.name, ''), u.username) AS name, person.seen_at,
                (SELECT task.created_at::timestamptz FROM tasks task WHERE task.id = person.task_id AND ${ACTIVE_TASK}) AS task_at
           FROM chat_event_card_people person JOIN users u ON u.id = person.user_id
          WHERE person.card_id = $1 AND person.required ORDER BY person.seen_at NULLS LAST, name`, [card.id]);
    const seen = { seen: rows.filter(row => row.seen_at).length, total: rows.length };
    // Names of those who have not looked are for whoever runs the event.
    if (!holds(user, 'edit_booking')) return seen;
    return { ...seen, people: rows.map(row => ({ name: row.name, seenAt: row.seen_at, taskAt: row.task_at })) };
}

async function viewCard(db, user, card, booking, people) {
    const view = { id: Number(card.id), kind: card.kind, revision: card.revision };
    if (isCancelled(booking)) return { ...view, state: 'cancelled' };
    if (!await canOpenEventCard(db, user, booking, people)) return { ...view, state: 'closed' };
    if (card.kind === 'kitchen_ready') {
        if (!concerns(card, user)) return { ...view, state: 'quiet' };
        if (card.closed_at) return { ...view, state: card.close_reason === 'superseded' ? 'superseded' : 'closed' };
        const serving = (await require('./kitchenReady').loadServings(db, [booking])).find(item => item.time === card.serving_time);
        const readyAt = serving?.readyAt || null;
        return { ...view, state: readyAt ? 'ready' : 'withdrawn', servingTime: card.serving_time, room: booking.room || '', readyAt };
    }
    const changes = FIELDS.filter(field => Object.hasOwn(card.changes, field.key) && holds(user, GROUP_RIGHTS[field.group]))
        .map(({ key, label }) => ({ key, label, ...card.changes[key] }));
    if (card.close_reason === 'reverted') return { ...view, state: 'reverted' };
    if (card.closed_at && card.close_reason !== 'superseded') return { ...view, state: isOver(booking) ? 'past' : 'closed' };
    if (!changes.length) return { ...view, state: 'quiet' };
    return {
        ...view, state: card.closed_at ? 'superseded' : 'open',
        // Which event it is: everybody who may open the card sees its date and time.
        event: cut(user, await loadEventTexts(db, booking)).filter(field => ['date', 'time'].includes(field.key)),
        changes, changedBy: card.author_name || '', changedAt: card.changed_at,
        canPress: !card.closed_at && !isOver(booking) && card.required === true && !card.seen_at,
        seenAt: card.required ? card.seen_at : null,
        ...await describePeople(db, user, card)
    };
}

/** Cards for one viewer. An id the person has no message of is simply absent from the answer. */
async function viewCards(db, user, rawIds) {
    const ids = [...new Set(rawIds.map(positiveId).filter(Boolean))].slice(0, MAX_CARDS_PER_REQUEST);
    if (!ids.length) return [];
    const own = await loadOwnCards(db, user, ids);
    const events = new Map();
    const views = [];
    for (const card of own.values()) {
        if (!events.has(card.booking_id)) {
            const booking = await loadEventBooking(db, card.booking_id);
            events.set(card.booking_id, { booking, people: booking ? await loadEventPeople(db, booking) : null });
        }
        const { booking, people } = events.get(card.booking_id);
        views.push(await viewCard(db, user, card, booking, people));
    }
    return views;
}

/** The event behind a card, for the sheet and the kitchen button. */
async function loadCardBooking(db, user, cardId) {
    const id = positiveId(cardId);
    const card = id && (await loadOwnCards(db, user, [id])).get(id);
    const booking = card && await loadEventBooking(db, card.booking_id);
    return booking && await canOpenEventCard(db, user, booking) ? booking : null;
}

async function finishTasks(db, bookingId, userId, status, actor) {
    const tasks = await db.query(
        `SELECT DISTINCT task.id FROM chat_event_card_people person JOIN chat_event_cards card ON card.id = person.card_id
           JOIN tasks task ON task.id = person.task_id
          WHERE card.booking_id = $1 AND person.user_id = $2 AND ${ACTIVE_TASK}`, [bookingId, userId]);
    for (const { id } of tasks.rows) {
        await require('../taskEngine').updateTaskStatus(id, status, actor, { sourceSurface: 'chat_event_card' })
            .catch(error => log.warn(`Event card task ${id} was not closed: ${error.message}`));
    }
}

/** «Бачив». A repeated press changes nothing; a press on an older revision is refused. */
async function markSeen(db, user, cardId, revision) {
    const id = positiveId(cardId);
    const card = id && (await loadOwnCards(db, user, [id])).get(id);
    if (!card) return { status: 404 };
    const saved = await db.query(
        `UPDATE chat_event_card_people person SET seen_at = COALESCE(person.seen_at, NOW())
           FROM chat_event_cards card
          WHERE person.card_id = $1 AND person.user_id = $2 AND person.required
            AND card.id = person.card_id AND card.closed_at IS NULL AND card.revision = $3
          RETURNING person.seen_at`, [id, user.id, Number(revision) || 0]);
    if (saved.rows.length) {
        await finishTasks(db, card.booking_id, user.id, 'done', user.username);
        await announceCard(db, id);
    }
    const [view] = await viewCards(db, user, [id]);
    return { status: saved.rows.length ? 200 : 409, card: view };
}

async function loadCardRules(db) {
    const { rows } = await db.query('SELECT code, is_active FROM rule_definitions WHERE code = ANY($1)', [RULE_CODES]);
    const active = new Map(rows.map(row => [row.code, row.is_active === true]));
    const rules = RULE_CODES.filter(code => active.has(code)).map(code => ({ code, active: active.get(code) }));
    // How many old chats would go at once: the person sees the number before switching on.
    const archive = rules.find(rule => rule.code === ARCHIVE_RULE && !rule.active);
    if (archive) archive.backlog = await countDueChannels(db);
    return rules;
}

/** Old event chats are archived only after somebody has seen how many there are. */
async function backlogConfirmed(db, code, active, backlog) {
    if (code !== ARCHIVE_RULE || active !== true || await isRuleActive(db, code)) return true;
    return Number.isInteger(backlog) && backlog >= await countDueChannels(db);
}

async function setCardRule(db, code, active) {
    if (!RULE_CODES.includes(code) || typeof active !== 'boolean') return false;
    // Changes that still wait would come back as an old «було» after the next switch-on.
    if (code === KINDS.booking_change.rule && !active) await db.query('DELETE FROM chat_event_changes');
    const saved = await db.query('UPDATE rule_definitions SET is_active = $2, updated_at = NOW() WHERE code = $1', [code, active]);
    return saved.rowCount === 1;
}

const isRuleActive = async (db, code) => (await db.query('SELECT 1 FROM rule_definitions WHERE code = $1 AND is_active', [code])).rows.length > 0;

/** Closes cards of cancelled and finished events, then keeps the people of the open ones up to date. */
async function refreshOpenCards(db) {
    const closed = await db.query(
        `WITH state AS (
            SELECT card.id, booking.id IS NULL OR booking.status = 'cancelled' AS cancelled, booking.past
              FROM chat_event_cards card LEFT JOIN (
                SELECT b.id, b.status, b.business_context,
                       COALESCE(times.ends_at < NOW(), b.date < (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text) AS past
                  FROM bookings b ${EVENT_TIMES_SQL}
              ) booking ON booking.id = card.booking_id AND booking.business_context = card.business_context
             WHERE card.closed_at IS NULL)
         UPDATE chat_event_cards card SET closed_at = NOW(), close_reason = CASE WHEN state.cancelled THEN 'cancelled' ELSE 'past' END
           FROM state WHERE state.id = card.id AND (state.cancelled OR state.past) RETURNING card.id`);
    for (const { id } of closed.rows) await announceCard(db, id);
    const stale = await db.query(
        `SELECT id, kind FROM chat_event_cards WHERE closed_at IS NULL
            AND (synced_at IS NULL OR synced_at < NOW() - make_interval(mins => $1)) ORDER BY synced_at NULLS FIRST, id LIMIT 20`, [RESYNC_MINUTES]);
    for (const card of stale.rows) {
        // A switched-off rule stops new messages at once, also for a card that is already open.
        if (await isRuleActive(db, KINDS[card.kind].rule)) await deliverCard(card.id, { db });
    }
}

async function createUnseenTasks(db) {
    if (!await isRuleActive(db, UNSEEN_RULE)) return;
    const due = await db.query(
        `SELECT card.id AS card_id, card.booking_id, booking.date, booking.time, person.user_id, u.username, message.channel_id,
                (SELECT task.id FROM chat_event_card_people other JOIN chat_event_cards c ON c.id = other.card_id
                   JOIN tasks task ON task.id = other.task_id
                  WHERE c.booking_id = card.booking_id AND other.user_id = person.user_id AND ${ACTIVE_TASK} LIMIT 1) AS task_id
           FROM chat_event_cards card
           JOIN bookings booking ON booking.id = card.booking_id AND booking.status = 'confirmed'
           JOIN chat_event_card_people person ON person.card_id = card.id AND person.required AND person.seen_at IS NULL
           JOIN users u ON u.id = person.user_id AND u.is_active IS TRUE
           JOIN LATERAL (SELECT m.channel_id FROM chat_event_card_messages m WHERE m.card_id = card.id AND m.limited = person.in_general LIMIT 1) message ON true
           LEFT JOIN tasks own ON own.id = person.task_id
          WHERE card.closed_at IS NULL AND card.kind = 'booking_change' AND card.due_at <= NOW()
            -- A task the person closed by hand for this very change does not come back.
            AND (own.id IS NULL OR own.created_at < card.changed_at)
          ORDER BY card.due_at LIMIT 100`);
    const { createTask } = require('../taskEngine');
    const { kyivClock } = require('../dashboardPeople');
    for (const row of due.rows) {
        try {
            let taskId = row.task_id;
            if (!taskId) {
                const [, month, day] = String(row.date).split('-');
                const task = await createTask({
                    title: `Подивитися зміни у святі ${day}.${month} о ${String(row.time).slice(0, 5)}`,
                    description: `Відкрий картку свята в чаті й натисни «Бачив». Задача закриється сама.\n/chat.html?channelId=${row.channel_id}`,
                    date: kyivClock().today, priority: 'high', assigned_to: row.username, owner_user_id: row.user_id,
                    businessContext: DEFAULT_BUSINESS_CONTEXT, created_by: 'system', source_type: 'trigger',
                    source_id: `event-card:${row.booking_id}:${row.user_id}`, duplicateMode: 'skip'
                });
                taskId = task.id;
            }
            await db.query('UPDATE chat_event_card_people SET task_id = $3 WHERE card_id = $1 AND user_id = $2', [row.card_id, row.user_id, taskId]);
            await announceCard(db, row.card_id);
        } catch (error) {
            log.warn(`Event card ${row.card_id}: task was not created: ${error.message}`);
        }
    }
}

/** A task nobody needs any more: seen, cancelled, finished, put back, or the person left the event. */
async function closeNeedlessTasks(db) {
    const needless = await db.query(
        `SELECT DISTINCT card.booking_id, person.user_id,
                BOOL_OR(person.seen_at IS NOT NULL AND card.closed_at IS NULL) AS seen
           FROM chat_event_card_people person JOIN chat_event_cards card ON card.id = person.card_id
           JOIN tasks task ON task.id = person.task_id AND ${ACTIVE_TASK}
          WHERE NOT EXISTS (
                SELECT 1 FROM chat_event_card_people waiting JOIN chat_event_cards c ON c.id = waiting.card_id
                 WHERE c.booking_id = card.booking_id AND c.closed_at IS NULL AND waiting.user_id = person.user_id
                   AND waiting.required AND waiting.seen_at IS NULL)
          GROUP BY card.booking_id, person.user_id LIMIT 100`);
    for (const row of needless.rows) await finishTasks(db, row.booking_id, row.user_id, row.seen ? 'done' : 'cancelled', 'system');
}

async function checkChatEventCards(deps = {}) {
    const db = deps.pool || database();
    await refreshOpenCards(db);
    await createUnseenTasks(db);
    await closeNeedlessTasks(db);
    await require('./records').sweepRecords(db);
    await require('./cleaning').checkCleaningCards(db, deps);
    await require('./requests').announceChangedRequests(db);
    await require('./eventFeedback').askAboutEvents(db, deps);
    await archivePastEventChats(db);
    // Changes whose event was never applied, for example because the card was switched off meanwhile.
    await db.query(`DELETE FROM chat_event_changes WHERE changed_at < NOW() - interval '7 days'`);
}

module.exports = {
    KINDS, RULE_CODES, SERVER_ONLY_EVENTS, announceBooking, announceBookingSoon, announceCard, applyBookingChange, backlogConfirmed, applyKitchenReady, checkChatEventCards,
    deliverCard, dueAt, eventView, findGeneralChannelId, isQaBooking, isRuleActive, loadCardBooking, loadChannelBooking, loadCardRules, markSeen, mergeChanges, queueBookingCardChange,
    runCardAction, setCardRule, viewCards, viewChannelEvent
};
