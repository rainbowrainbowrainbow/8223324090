'use strict';

/**
 * Guest chat of an event.
 *
 * It has its own tables, routes and credential and never reads chat_messages. A guest is an
 * event_guest_invites row, not a CRM user: the browser holds a random session token whose
 * hash is stored here, and no staff endpoint accepts that token.
 */

const crypto = require('node:crypto');

const TERM_DAYS = Object.freeze([1, 7, 30]);
const MAX_OPEN_INVITES = 50;
const MAX_TEXT_LENGTH = 2000;
const MAX_NAME_LENGTH = 60;
const PAGE_SIZE = 100;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

// The one definition of "this invite still gives access"; confirmation is checked separately.
const LIVE = `i.revoked_at IS NULL AND i.expires_at > NOW() AND COALESCE(c.is_archived, false) = false`;
const BOOKING_ID = `COALESCE(NULLIF(btrim(c.linked_booking_id::text), ''),
    CASE WHEN c.linked_entity_type = 'booking'
         THEN COALESCE(NULLIF(btrim(c.linked_entity_key::text), ''), NULLIF(btrim(c.linked_entity_id::text), '')) END)`;

function newToken() {
    return crypto.randomBytes(32).toString('base64url');
}

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function isToken(value) {
    return typeof value === 'string' && TOKEN_RE.test(value);
}

// Control, invisible and text-direction characters could disguise a name or a message.
// U+200D stays: it joins emoji.
const HIDDEN_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/gu;
// The pages separate a name from its role with a dot, so a name must not contain one.
const NAME_SEPARATORS = /[\u00B7\u2022\u2027\u2219\u22C5\u30FB]/g;

function cleanName(value) {
    if (typeof value !== 'string') return null;
    const name = value.replace(/[\r\n\t]+/g, ' ').replace(HIDDEN_CHARS, '').replace(NAME_SEPARATORS, ' ').replace(/\s+/g, ' ').trim();
    return /[\p{L}\p{N}]/u.test(name) && name.length >= 2 && name.length <= MAX_NAME_LENGTH ? name : null;
}

function cleanText(value) {
    if (typeof value !== 'string') return null;
    const text = value.replace(/\r\n?/g, '\n').replace(HIDDEN_CHARS, '').trim();
    return text && text.length <= MAX_TEXT_LENGTH ? text : null;
}

function inviteState(row) {
    if (row.revoked_at) return 'revoked';
    if (row.expired) return 'expired';
    if (row.confirmed_at) return 'confirmed';
    return row.used_at ? 'pending' : 'unused';
}

function mapInvite(row) {
    return {
        id: Number(row.id),
        state: inviteState(row),
        guestName: row.guest_name || null,
        termDays: Number(row.term_days),
        createdAt: row.created_at,
        createdByName: row.created_by_name || null,
        expiresAt: row.expires_at,
        joinedAt: row.used_at || null,
        confirmedAt: row.confirmed_at || null
    };
}

// Guests get exactly these fields. `own` replaces every internal identifier of a sender.
function mapGuestMessage(row, inviteId) {
    return {
        id: Number(row.id),
        name: row.sender_name,
        kind: row.sender_kind,
        own: row.invite_id !== null && Number(row.invite_id) === Number(inviteId),
        text: row.body,
        at: row.created_at
    };
}

function mapStaffMessage(row, userId) {
    return {
        id: Number(row.id),
        name: row.sender_name,
        kind: row.sender_kind,
        own: row.sender_user_id !== null && Number(row.sender_user_id) === Number(userId),
        text: row.body,
        at: row.created_at
    };
}

/* ---------- Manager side. Callers authorize the actor and the channel first. ---------- */

async function isEventChannel(db, channelId) {
    const { rows } = await db.query(
        `SELECT 1 FROM chat_channels c
          WHERE c.id = $1 AND COALESCE(c.is_archived, false) = false
            AND COALESCE(c.is_dm, false) = false AND ${BOOKING_ID} IS NOT NULL`, [channelId]);
    return rows.length === 1;
}

async function createInvite(db, { channelId, termDays, userId }) {
    if (!TERM_DAYS.includes(termDays)) return { error: 'invalid_term' };
    const token = newToken();
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        // The lock keeps a parallel archive from missing this invite and serializes the limit.
        const { rows: [channel] } = await client.query(
            `SELECT c.id FROM chat_channels c
              WHERE c.id = $1 AND COALESCE(c.is_archived, false) = false FOR NO KEY UPDATE`, [channelId]);
        const { rows: [open] } = await client.query(
            `SELECT COUNT(*)::int AS count FROM event_guest_invites
              WHERE channel_id = $1 AND revoked_at IS NULL AND expires_at > NOW()`, [channelId]);
        if (!channel || open.count >= MAX_OPEN_INVITES) {
            await client.query('ROLLBACK');
            return { error: channel ? 'too_many_invites' : 'channel_not_found' };
        }
        const { rows: [row] } = await client.query(
            `INSERT INTO event_guest_invites (channel_id, token_hash, term_days, created_by, expires_at)
             VALUES ($1, $2, $3::smallint, $4, NOW() + make_interval(hours => $3::int * 24))
             RETURNING *, false AS expired`, [channelId, hashToken(token), termDays, userId]);
        await client.query('COMMIT');
        return { invite: mapInvite(row), token };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function listInvites(db, channelId) {
    const { rows } = await db.query(
        `SELECT i.*, i.expires_at <= NOW() AS expired, COALESCE(NULLIF(u.name, ''), u.username) AS created_by_name
           FROM event_guest_invites i LEFT JOIN users u ON u.id = i.created_by
          WHERE i.channel_id = $1
          ORDER BY (i.revoked_at IS NULL AND i.expires_at > NOW()) DESC, i.id DESC LIMIT 100`, [channelId]);
    return rows.map(mapInvite);
}

async function confirmInvite(db, { channelId, inviteId, userId }) {
    const { rows: [row] } = await db.query(
        `UPDATE event_guest_invites i SET confirmed_at = NOW(), confirmed_by = $3
           FROM chat_channels c
          WHERE i.id = $2 AND i.channel_id = $1 AND c.id = i.channel_id
            AND i.used_at IS NOT NULL AND i.confirmed_at IS NULL AND ${LIVE}
          RETURNING i.*, false AS expired`, [channelId, inviteId, userId]);
    return row ? mapInvite(row) : null;
}

async function revokeInvite(db, { channelId, inviteId, userId }) {
    const { rows: [row] } = await db.query(
        `UPDATE event_guest_invites i SET revoked_at = NOW(), revoked_by = $3, revoke_reason = 'manager'
          WHERE i.id = $2 AND i.channel_id = $1 AND i.revoked_at IS NULL
          RETURNING i.*, i.expires_at <= NOW() AS expired`, [channelId, inviteId, userId]);
    return row ? mapInvite(row) : null;
}

// afterId = 0 returns the newest page; otherwise the next messages after that id.
async function readMessages(db, channelId, { afterId = 0, since = null } = {}) {
    const newest = !afterId;
    const { rows } = await db.query(
        `SELECT m.* FROM event_guest_messages m
          WHERE m.channel_id = $1 AND m.id > $2 AND ($3::timestamptz IS NULL OR m.created_at >= $3::timestamptz)
          ORDER BY m.id ${newest ? 'DESC' : 'ASC'} LIMIT ${PAGE_SIZE}`, [channelId, afterId, since]);
    return newest ? rows.reverse() : rows;
}

async function addStaffMessage(db, { channelId, userId, text }) {
    const { rows: [row] } = await db.query(
        `INSERT INTO event_guest_messages (channel_id, sender_user_id, sender_kind, sender_name, body)
         SELECT c.id, u.id, 'staff', LEFT(COALESCE(NULLIF(u.name, ''), 'Команда свята'), 120), $3
           FROM chat_channels c JOIN users u ON u.id = $2
          WHERE c.id = $1 AND COALESCE(c.is_archived, false) = false
         RETURNING *`, [channelId, userId, text]);
    return row || null;
}

/* ---------- Guest side. The session token is the only authority. ---------- */

// Tells whether a link can still be used, without using it up.
async function findUsableInvite(db, token) {
    if (!isToken(token)) return null;
    const { rows: [row] } = await db.query(
        `SELECT i.id, i.used_at IS NOT NULL AS used, i.session_hash
           FROM event_guest_invites i JOIN chat_channels c ON c.id = i.channel_id
          WHERE i.token_hash = $1 AND ${LIVE}`, [hashToken(token)]);
    return row ? { id: Number(row.id), used: row.used, sessionHash: row.session_hash } : null;
}

// One UPDATE decides the winner, so two simultaneous openings of a link admit one guest.
async function redeemInvite(db, { token, name }) {
    if (!isToken(token)) return null;
    const session = newToken();
    const { rows: [row] } = await db.query(
        `UPDATE event_guest_invites i SET used_at = NOW(), guest_name = $2, session_hash = $3
           FROM chat_channels c
          WHERE i.token_hash = $1 AND c.id = i.channel_id AND i.used_at IS NULL AND ${LIVE}
          RETURNING i.id, i.expires_at`, [hashToken(token), name, hashToken(session)]);
    return row ? { id: Number(row.id), expiresAt: row.expires_at, session } : null;
}

async function loadSession(db, inviteId, session) {
    if (!isToken(session)) return null;
    // confirmed_at stays text: a JS Date would drop the microseconds used as the history bound.
    const { rows: [row] } = await db.query(
        `SELECT i.id, i.channel_id, i.guest_name, i.expires_at, i.confirmed_at::text AS confirmed_at,
                (SELECT b.date::text FROM bookings b WHERE b.id::text = ${BOOKING_ID}) AS event_date
           FROM event_guest_invites i JOIN chat_channels c ON c.id = i.channel_id
          WHERE i.id = $1 AND i.session_hash = $2 AND ${LIVE}`, [inviteId, hashToken(session)]);
    if (!row) return null;
    return {
        inviteId: Number(row.id),
        channelId: Number(row.channel_id),
        name: row.guest_name,
        expiresAt: row.expires_at,
        confirmed: row.confirmed_at !== null,
        confirmedAt: row.confirmed_at,
        eventDate: row.event_date ? String(row.event_date).slice(0, 10) : null
    };
}

// Access is checked again inside the INSERT, so a revoke between the two steps wins.
async function addGuestMessage(db, { inviteId, text }) {
    const { rows: [row] } = await db.query(
        `INSERT INTO event_guest_messages (channel_id, invite_id, sender_kind, sender_name, body)
         SELECT i.channel_id, i.id, 'guest', i.guest_name, $2
           FROM event_guest_invites i JOIN chat_channels c ON c.id = i.channel_id
          WHERE i.id = $1 AND i.confirmed_at IS NOT NULL AND ${LIVE}
         RETURNING *`, [inviteId, text]);
    return row || null;
}

// Of the given invites, those that still give access, with their confirmation time.
async function loadLiveInvites(db, inviteIds) {
    if (!inviteIds.length) return new Map();
    const { rows } = await db.query(
        `SELECT i.id, i.confirmed_at FROM event_guest_invites i JOIN chat_channels c ON c.id = i.channel_id
          WHERE i.id = ANY($1::bigint[]) AND ${LIVE}`, [inviteIds]);
    return new Map(rows.map(row => [Number(row.id), { confirmedAt: row.confirmed_at }]));
}

module.exports = {
    TERM_DAYS, MAX_OPEN_INVITES, MAX_TEXT_LENGTH, MAX_NAME_LENGTH,
    hashToken, isToken, cleanName, cleanText, mapGuestMessage, mapStaffMessage,
    isEventChannel, createInvite, listInvites, confirmInvite, revokeInvite, readMessages, addStaffMessage,
    findUsableInvite, redeemInvite, loadSession, addGuestMessage, loadLiveInvites
};
