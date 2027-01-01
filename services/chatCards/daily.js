'use strict';

/**
 * Shared cards of the day in one chosen chat («Керівники»): the morning summary and the handover of the shift.
 * Spec: docs/specs/chat-daily-cards.md
 *
 * The switch of a card lives in the settings of the chat it goes to: rule_definitions keeps { channel_id }.
 * A message stores { dailyCard: { id, kind } } and a neutral text. The card row keeps only numbers of records, and
 * every reader gets their titles by their own rights at the moment they ask. No sums anywhere.
 */
const { createLogger } = require('../../utils/logger');
const { resolveCapability } = require('../accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { userBusinessModuleState } = require('../businessModuleRegistry');
const { companyDay, loadCompanyWorkingHours } = require('../companyWorkingHours');
const { addCalendarDays, kyivClock } = require('../dashboardPeople');
const { notRoundTestSql } = require('../locationRoundTestMode');
const { canReadParkChatBooking, canReadParkChatChannel, positiveId } = require('../parkChatAccess');
const { taskIsRepairSql } = require('../taskTaxonomy');
const { taskActiveWorkSql, taskWorkloadDateSql } = require('../taskAutomationPolicy');
const { taskIsPersonalSql } = require('../taskModeSql');
const { buildTaskVisibilityScope } = require('../taskPolicy');
const { kyivWallTimeToUtc } = require('../taskScheduling');
const { taskUrl } = require('../../js/task-links');
const { GROUP_RIGHTS, canOpenEventCard, holds } = require('./access');
const { bookingUrl, eventFields } = require('./eventBrief');
const { EVENT_TIMES_SQL, isQaBooking, loadEventBooking } = require('./eventData');

const log = createLogger('ChatDailyCards');

const MINUTE = 60_000;
const SUMMARY_AT_MINUTES = 9 * 60;
const HANDOVER_BEFORE_CLOSE_MINUTES = 30;
const MAX_ITEMS = 200;
const SHOWN = 5;
const MAX_NOTE = 1000;
const MAX_CARDS_PER_REQUEST = 50;
const CENTER_NOTES = 8;

const KINDS = Object.freeze({
    morning_summary: {
        rule: 'chat_daily_summary', text: 'Ранковий підсумок',
        // From 9:00 until the park closes: after a pause of the server the morning still gets its summary.
        window: (date, { closesAt }) => ({ from: kyivWallTimeToUtc(date, SUMMARY_AT_MINUTES), until: closesAt }),
        collect: collectSummary, view: viewSummary
    },
    shift_handover: {
        rule: 'chat_daily_handover', text: 'Передача зміни',
        window: (date, { closesAt }) => ({
            from: new Date(closesAt.getTime() - HANDOVER_BEFORE_CLOSE_MINUTES * MINUTE), until: kyivWallTimeToUtc(addCalendarDays(date, 1), 0)
        }),
        collect: collectHandover, view: viewHandover
    }
});
const RULE_CODES = Object.freeze(Object.values(KINDS).map(kind => kind.rule));

function database() {
    return require('../../db').pool;
}

/**
 * A chat a card may go to: made by people for people. Not the general chat of the company, not one everybody may
 * join by themselves, not a private conversation and not the chat of an event, which may have guests.
 */
const ELIGIBLE_CHANNEL_SQL = `COALESCE(c.is_archived, false) = false AND COALESCE(c.is_dm, false) = false AND c.is_default IS NOT TRUE
    AND COALESCE(c.type, 'general') NOT IN ('dm', 'assistant', 'crm', 'booking') AND c.linked_booking_id IS NULL AND c.linked_entity_type IS NULL`;

const isEligibleChannel = async (db, channelId) => (await db.query(
    `SELECT 1 FROM chat_channels c WHERE c.id = $1 AND ${ELIGIBLE_CHANNEL_SQL}`, [channelId])).rows.length === 1;

// ---- What happened ----

/**
 * Drafts of the assistant, attendance and integrations are not work of the team. A mark counts only as a whole word
 * between separators («tasks_ai_draft_commit»): inside a word it is something else, like «ai» in «task_checklist_repair».
 */
const MACHINE_MARK_SQL = `(${['source_type', 'type', 'source_module', 'source_entity_type', 'related_entity_type']
        .map(column => `LOWER(COALESCE(t.${column}, '')) ~ '(^|[^a-z])(attendance|hermes|integration|ai)([^a-z]|$)'`).join(' OR ')})`;

/** Work of the team. Private tasks and the closed test of the rounds are left out here and once more for each reader. */
const TEAM_TASK_SQL = `COALESCE(t.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = '${DEFAULT_BUSINESS_CONTEXT}'
    AND COALESCE(t.visibility, 'team') = 'team' AND NOT ${taskIsPersonalSql('t')} AND NOT ${MACHINE_MARK_SQL} AND ${notRoundTestSql('t')}`;
const AWAKE_SQL = `NOT COALESCE(t.snoozed_until > NOW() AT TIME ZONE 'UTC', false)`;

const taskIds = async (db, where, params) => (await db.query(
    `SELECT t.id FROM tasks t WHERE ${TEAM_TASK_SQL} AND ${where}
      ORDER BY (t.priority IN ('urgent', 'high')) DESC, ${taskWorkloadDateSql('t', '$1::date')} DESC NULLS LAST, t.id DESC LIMIT ${MAX_ITEMS}`, params)).rows
    .map(row => row.id);

const eventIds = async (db, where, params) => (await db.query(
    `SELECT b.id, b.extra_data FROM bookings b ${EVENT_TIMES_SQL}
      WHERE b.business_context = '${DEFAULT_BUSINESS_CONTEXT}' AND COALESCE(b.linked_to, '') = ''
        AND COALESCE(b.status, 'confirmed') NOT IN ('cancelled', 'preliminary') AND ${where}
      ORDER BY b.date, b.time, b.id LIMIT ${MAX_ITEMS}`, params)).rows
    .filter(row => !isQaBooking(row)).map(row => row.id);

/** Yesterday: events, breakages reported that day, tasks whose last day it was and that are still open or were missed. */
async function collectSummary(db, { today }) {
    const yesterday = addCalendarDays(today, -1);
    return {
        events: await eventIds(db, 'LEFT(b.date, 10) = $1', [yesterday]),
        repairs: await taskIds(db, `${taskIsRepairSql('t')} AND LOWER(COALESCE(t.status, 'todo')) <> 'cancelled'
            AND (t.created_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date = $2::date`, [today, yesterday]),
        tasks: await taskIds(db, `NOT ${taskIsRepairSql('t')} AND (
            (${taskActiveWorkSql('t')} AND ${AWAKE_SQL} AND ${taskWorkloadDateSql('t', '$1::date')} = $2::date)
            OR (t.outcome = 'missed' AND (t.missed_at AT TIME ZONE 'Europe/Kyiv')::date = $2::date))`, [today, yesterday])
    };
}

/** What the next shift takes over: open breakages, tasks past their time, events until the end of tomorrow. */
async function collectHandover(db, { today, now }) {
    return {
        events: await eventIds(db, 'times.starts_at > $1 AND LEFT(b.date, 10) <= $2', [now, addCalendarDays(today, 1)]),
        repairs: await taskIds(db, `${taskIsRepairSql('t')} AND ${taskActiveWorkSql('t')} AND ${AWAKE_SQL}`, [today]),
        tasks: await taskIds(db, `NOT ${taskIsRepairSql('t')} AND ${taskActiveWorkSql('t')} AND ${AWAKE_SQL}
            AND (${taskWorkloadDateSql('t', '$1::date')} < $1::date OR t.deadline < ($2::timestamptz AT TIME ZONE 'UTC'))`, [today, now])
    };
}

// ---- One message a day ----

async function loadActiveRules(db) {
    const { rows } = await db.query(
        `SELECT code, updated_at::timestamptz AS updated_at, conditions->>'channel_id' AS channel_id FROM rule_definitions WHERE code = ANY($1) AND is_active`, [RULE_CODES]);
    return new Map(rows.map(row => [row.code, { channelId: positiveId(row.channel_id), changedAt: new Date(row.updated_at) }]));
}

/** The card of the day that still has no message. The row is made once; a card that waits follows the switch to another chat. */
async function claimCard(db, name, { today, now, channelId }) {
    const key = [DEFAULT_BUSINESS_CONTEXT, name, today];
    const known = (await db.query(
        'SELECT delivered_at FROM chat_daily_cards WHERE business_context = $1 AND kind = $2 AND day = $3', key)).rows[0];
    if (known?.delivered_at) return null;
    const items = await KINDS[name].collect(db, { today, now });
    return (await db.query(
        `INSERT INTO chat_daily_cards AS card (business_context, kind, day, channel_id, items) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (business_context, kind, day) DO UPDATE SET channel_id = EXCLUDED.channel_id, items = EXCLUDED.items
          WHERE card.delivered_at IS NULL RETURNING card.*`, [...key, channelId, JSON.stringify(items)])).rows[0] || null;
}

async function postCard(db, card, deps) {
    const sendBotMessage = deps.sendBotMessage || require('../chatService').sendBotMessage;
    const fanOut = deps.fanOut || require('../chatMessageFanout').fanOutChatMessage;
    const kind = KINDS[card.kind];
    const message = await sendBotMessage(card.channel_id, kind.text, {
        sender: 'system', contentType: 'system', metadata: { dailyCard: { id: Number(card.id), kind: card.kind } }, clientMessageId: `daily-card:${card.id}`,
        // Whoever locks the row first writes the message. The switch is asked once more at this very moment.
        beforeInsert: async client => (await client.query(
            `SELECT 1 FROM chat_daily_cards card
               JOIN rule_definitions rule ON rule.code = $3 AND rule.is_active AND rule.conditions->>'channel_id' = $2::text
               JOIN chat_channels c ON c.id = card.channel_id AND ${ELIGIBLE_CHANNEL_SQL}
              WHERE card.id = $1 AND card.delivered_at IS NULL AND card.channel_id = $2::int FOR UPDATE OF card`,
            [card.id, card.channel_id, kind.rule])).rows.length === 1,
        withStored: (client, row) => client.query('UPDATE chat_daily_cards SET message_id = $2, delivered_at = NOW() WHERE id = $1', [card.id, row.id])
    });
    // Nobody is the sender: whichever account the message is written with, its owner may need the push.
    if (message && !message.duplicate) await fanOut({ via: 'card', channelId: Number(card.channel_id), message, senderId: 0 });
    return Boolean(message && !message.duplicate);
}

async function checkDailyCards(deps = {}) {
    const db = deps.pool || database();
    const now = deps.now || new Date();
    const rules = await loadActiveRules(db);
    if (!rules.size) return 0;
    const { today } = kyivClock(now);
    const day = companyDay(await loadCompanyWorkingHours(db), today);
    let sent = 0;
    for (const [name, kind] of Object.entries(KINDS)) {
        const rule = rules.get(kind.rule);
        const { from, until } = kind.window(today, day);
        // Switched on after today's hour, it starts with the next one: a switch never sends at once.
        if (!rule?.channelId || now < from || now >= until || rule.changedAt > from) continue;
        try {
            if (!await isEligibleChannel(db, rule.channelId)) continue;
            const card = await claimCard(db, name, { today, now, channelId: rule.channelId });
            if (card && await postCard(db, card, deps)) sent++;
        } catch (error) {
            // The other card must not wait; this one is tried again in a minute.
            log.warn(`Daily card «${name}» was not sent: ${error.message}`);
        }
    }
    return sent;
}

// ---- What one reader sees ----

const canOpenTasks = user => resolveCapability(user, '/tasks', { type: 'page' }).allowed === true
    && userBusinessModuleState(user, DEFAULT_BUSINESS_CONTEXT, 'tasks').available;

/**
 * { total, hidden, items } for the reader, or null without access to tasks at all. `hidden` only says that there is
 * something this person may not see: «немає» would be untrue then.
 * Breakages (`shared`) are read by everybody in the chat, by the decision of the owner; the executor and the link still
 * need the right to that task. See docs/access-decisions/ACCESS-2026-12-29-chat-daily-cards.md
 */
async function viewTasks(db, user, ids, { shared = false } = {}) {
    const mayOpen = canOpenTasks(user);
    if (!mayOpen && !shared) return null;
    if (!ids.length) return { total: 0, hidden: false, items: [] };
    const params = [ids];
    const scope = mayOpen ? buildTaskVisibilityScope(user, params, 't') : 'AND false';
    const { rows } = await db.query(
        `SELECT t.id, t.title, LOWER(COALESCE(t.status, 'todo')) AS status, t.outcome, ${taskActiveWorkSql('t')} AS open, (true ${scope}) AS own,
                COALESCE(NULLIF(owner.name, ''), owner.username, NULLIF(t.assigned_to, '')) AS owner
           FROM tasks t LEFT JOIN users owner ON owner.id = t.owner_user_id
          WHERE t.id = ANY($1::int[]) AND ${TEAM_TASK_SQL}
          ORDER BY ${taskActiveWorkSql('t')} DESC, array_position($1::int[], t.id)`, params);
    const visible = rows.filter(row => shared || row.own);
    return {
        total: visible.length, hidden: visible.length < rows.length,
        items: visible.slice(0, SHOWN).map(row => ({
            title: row.title,
            state: row.open ? 'open' : row.outcome === 'missed' ? 'missed' : ['done', 'completed', 'complete'].includes(row.status) ? 'done' : 'closed',
            ...(row.own ? { owner: row.owner || '', url: taskUrl(row.id, { businessContext: DEFAULT_BUSINESS_CONTEXT }) } : {})
        }))
    };
}

/** { all, visible }: events that still stand, and those of them this person may open. */
async function loadEvents(db, user, ids) {
    const all = [];
    const visible = [];
    for (const id of ids) {
        const booking = await loadEventBooking(db, id);
        if (!booking || ['cancelled', 'preliminary'].includes(booking.status)) continue;
        all.push(booking);
        const canRead = await canReadParkChatBooking(db, user, id);
        if (canRead || await canOpenEventCard(db, user, booking)) visible.push({ booking, canRead });
    }
    return { all, visible };
}

async function viewSummary(db, user, card) {
    const { events = [], repairs = [], tasks = [] } = card.items;
    let held = null;
    if (holds(user, GROUP_RIGHTS.place)) {
        const { all, visible } = await loadEvents(db, user, events);
        // A part of the number would look like the whole day.
        if (all.length === visible.length) held = all.length;
    }
    return {
        state: 'open', about: addCalendarDays(card.day, -1), events: held,
        repairs: await viewTasks(db, user, repairs, { shared: true }), tasks: await viewTasks(db, user, tasks)
    };
}

async function viewHandover(db, user, card) {
    const { events = [], repairs = [], tasks = [] } = card.items;
    let ahead = null;
    if (holds(user, GROUP_RIGHTS.place)) {
        const { all, visible } = await loadEvents(db, user, events);
        ahead = { total: visible.length, hidden: visible.length < all.length, items: [] };
        for (const { booking, canRead } of visible.slice(0, SHOWN)) {
            ahead.items.push({ ...await eventFields(db, user, booking), ...(canRead ? { url: bookingUrl(booking) } : {}) });
        }
    }
    const own = positiveId(user.id);
    return {
        state: card.superseded && !card.handed_at ? 'past' : 'open', day: card.day, events: ahead,
        repairs: await viewTasks(db, user, repairs, { shared: true }), tasks: await viewTasks(db, user, tasks),
        note: card.note || '', handedAt: card.handed_at, handedBy: card.handed_by || '', acceptedAt: card.accepted_at, acceptedBy: card.accepted_by || '',
        canHandOver: !card.handed_at && !card.superseded,
        canAccept: Boolean(card.handed_at) && !card.accepted_at && Number(card.handed_by_user_id) !== own
    };
}

const CARD_SQL = `SELECT card.*, card.day::text AS day,
        COALESCE(NULLIF(handed.name, ''), handed.username) AS handed_by, COALESCE(NULLIF(accepted.name, ''), accepted.username) AS accepted_by,
        EXISTS (SELECT 1 FROM chat_daily_cards newer WHERE newer.business_context = card.business_context AND newer.kind = card.kind
            AND newer.day > card.day AND newer.delivered_at IS NOT NULL) AS superseded
   FROM chat_daily_cards card LEFT JOIN users handed ON handed.id = card.handed_by_user_id LEFT JOIN users accepted ON accepted.id = card.accepted_by_user_id
  WHERE card.business_context = '${DEFAULT_BUSINESS_CONTEXT}' AND card.delivered_at IS NOT NULL`;

/** Cards of the chats this person reads now. A card copied or forwarded elsewhere opens nothing. */
async function loadReadableCards(db, user, rawIds) {
    const ids = [...new Set(rawIds.map(positiveId).filter(Boolean))].slice(0, MAX_CARDS_PER_REQUEST);
    if (!ids.length) return [];
    const { rows } = await db.query(`${CARD_SQL} AND card.id = ANY($1::bigint[]) ORDER BY card.id`, [ids]);
    return keepReadable(db, user, rows);
}

async function keepReadable(db, user, cards) {
    const readable = new Map();
    for (const { channel_id: id } of cards) if (!readable.has(id)) readable.set(id, await canReadParkChatChannel(db, user, id));
    return cards.filter(card => readable.get(card.channel_id));
}

const viewCard = async (db, user, card) => ({ id: Number(card.id), kind: card.kind, ...await KINDS[card.kind].view(db, user, card) });

async function viewCards(db, user, rawIds) {
    const views = [];
    for (const card of await loadReadableCards(db, user, rawIds)) if (KINDS[card.kind]) views.push(await viewCard(db, user, card));
    return views;
}

// ---- «Передав» and «Прийняв» ----

function announceCard(card) {
    const channelId = Number(card.channel_id);
    require('../websocket').broadcastToChannel(channelId, 'chat:card-changed', { channelId, dailyCardId: Number(card.id) });
}

/** Whoever reads the chat may press, except a person blocked there. Two presses at once: the first one counts. */
async function press(db, user, cardId, sql, params) {
    const [card] = await loadReadableCards(db, user, [cardId]);
    if (card?.kind !== 'shift_handover') return { status: 404 };
    if (await require('../chatService').getActiveChatBlock(card.channel_id, user.id, db)) return { status: 403 };
    const saved = (await db.query(sql, [card.id, user.id, ...params])).rows[0];
    if (saved) announceCard(saved);
    const [view] = await viewCards(db, user, [card.id]);
    return { status: saved ? 200 : 409, card: view };
}

async function handOver(db, user, cardId, rawNote) {
    if (rawNote !== undefined && rawNote !== null && typeof rawNote !== 'string') return { status: 400 };
    const note = String(rawNote || '').replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
    if (note.length > MAX_NOTE) return { status: 400 };
    return press(db, user, cardId,
        `UPDATE chat_daily_cards card SET handed_at = NOW(), handed_by_user_id = $2, note = NULLIF($3, '')
          WHERE id = $1 AND handed_at IS NULL AND NOT EXISTS (SELECT 1 FROM chat_daily_cards newer WHERE newer.kind = card.kind
            AND newer.business_context = card.business_context AND newer.day > card.day AND newer.delivered_at IS NOT NULL) RETURNING *`, [note]);
}

const accept = (db, user, cardId) => press(db, user, cardId,
    `UPDATE chat_daily_cards SET accepted_at = NOW(), accepted_by_user_id = $2
      WHERE id = $1 AND handed_at IS NOT NULL AND accepted_at IS NULL AND handed_by_user_id IS DISTINCT FROM $2 RETURNING *`, []);

/** «Передача зміни» in the operations center shows the same notes, to the readers of that chat only. */
async function centerNotes(db, user) {
    const { rows } = await db.query(`${CARD_SQL} AND card.kind = 'shift_handover' AND card.note IS NOT NULL ORDER BY card.day DESC LIMIT ${CENTER_NOTES}`);
    return (await keepReadable(db, user, rows)).map(card => ({ author: card.handed_by || '', text: card.note, createdAt: card.handed_at }));
}

// ---- Switches ----

/** Switches of this chat, or an empty list when daily cards may not go here. */
async function loadRules(db, user, rawChannelId) {
    const channelId = positiveId(rawChannelId);
    if (!channelId || !await canReadParkChatChannel(db, user, channelId) || !await isEligibleChannel(db, channelId)) return [];
    const rules = await loadActiveRules(db);
    return RULE_CODES.map(code => {
        const target = rules.get(code)?.channelId;
        return { code, active: target === channelId, elsewhere: Boolean(target) && target !== channelId };
    });
}

async function setRule(db, user, code, active, rawChannelId) {
    if (!RULE_CODES.includes(code) || typeof active !== 'boolean' || !(await loadRules(db, user, rawChannelId)).length) return false;
    const channelId = positiveId(rawChannelId);
    // Switching on moves the card here; switching off touches only a card that goes here.
    const saved = await db.query(
        `UPDATE rule_definitions SET is_active = $2, conditions = jsonb_build_object('channel_id', $3::int), updated_at = NOW()
          WHERE code = $1 AND ($2 OR conditions->>'channel_id' = $3::text)
            AND NOT (is_active = $2 AND conditions->>'channel_id' = $3::text)`, [code, active, channelId]);
    return saved.rowCount === 1 || (await loadRules(db, user, channelId)).some(rule => rule.code === code && rule.active === active);
}

module.exports = { KINDS, MAX_NOTE, RULE_CODES, accept, centerNotes, checkDailyCards, handOver, loadRules, setRule, viewCards };
