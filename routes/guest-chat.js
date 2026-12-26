'use strict';

/**
 * Public API of the event guest page.
 *
 * It never reads req.user and accepts only the guest cookie of the invitation named in the
 * path. The cookie is worthless on every other route.
 */

const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { createWriteRateLimiter } = require('../middleware/rateLimit');
const guests = require('../services/eventGuestChat');
const stream = require('../services/eventGuestStream');

const log = createLogger('GuestChatAPI');
const COOKIE_PATH = '/api/guest-chat';
const SEND_WINDOW_MS = 60_000;
const SEND_MAX = 20;

// Guests of one event often share the venue's Wi-Fi address, so the address limits are wide.
// A token has 256 random bits: they stop floods, guessing is hopeless anyway.
const joinLimiter = createWriteRateLimiter('guest-chat-join', { windowMs: 900_000, max: 300, methods: ['POST'] });
const sendIpLimiter = createWriteRateLimiter('guest-chat-send', { windowMs: 60_000, max: 600, methods: ['POST'] });

const sendCounts = new Map();
function sendLimiter(req, res, next) {
    const now = Date.now();
    if (sendCounts.size > 1000) {
        for (const [key, entry] of sendCounts) if (now - entry.start > SEND_WINDOW_MS) sendCounts.delete(key);
    }
    let entry = sendCounts.get(req.guest.inviteId);
    if (!entry || now - entry.start > SEND_WINDOW_MS) {
        entry = { start: now, count: 0 };
        sendCounts.set(req.guest.inviteId, entry);
    }
    entry.count += 1;
    if (entry.count <= SEND_MAX) return next();
    res.set('Retry-After', String(Math.max(1, Math.ceil((SEND_WINDOW_MS - (now - entry.start)) / 1000))));
    return res.status(429).json({ error: 'Забагато повідомлень. Зачекайте хвилину.', code: 'guest_send_rate_limited' });
}

const cookieName = inviteId => `eg_guest_${inviteId}`;

function readCookie(req, name) {
    for (const part of String(req.headers.cookie || '').split(';')) {
        const at = part.indexOf('=');
        if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
    }
    return null;
}

const accessEnded = res => res.status(401).json({
    error: 'Доступ до цього чату завершено. Попросіть менеджера про нове посилання.', code: 'guest_access_ended' });

// One answer for a wrong, used, expired, revoked and archived link: it reveals nothing.
const linkRefused = res => res.status(404).json({
    error: 'Це посилання не діє. Попросіть менеджера про нове.', code: 'guest_link_invalid' });

const wrap = handler => async (req, res) => {
    try {
        await handler(req, res);
    } catch (err) {
        log.error('Guest chat request failed', { code: err?.code, message: err?.message });
        if (!res.headersSent) res.status(503).json({ error: 'Чат тимчасово недоступний. Спробуйте ще раз.', code: 'guest_chat_unavailable' });
    }
};

// Another site cannot add this header without a CORS permission, which we never give.
function requireGuestClient(req, res, next) {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && (req.get('X-Guest-Chat') !== '1' || !req.is('application/json'))) {
        return res.status(403).json({ error: 'Запит відхилено.', code: 'guest_client_required' });
    }
    return next();
}

function sessionView(guest) {
    if (!guest.confirmed) return { state: 'pending', name: guest.name };
    return { state: 'confirmed', name: guest.name, eventDate: guest.eventDate, expiresAt: guest.expiresAt };
}

async function requireGuestSession(req, res, next) {
    const id = /^[1-9][0-9]{0,17}$/.test(req.params.inviteId) ? req.params.inviteId : null;
    try {
        const guest = id && await guests.loadSession(pool, id, readCookie(req, cookieName(id)));
        if (!guest) return accessEnded(res);
        req.guest = guest;
        return next();
    } catch (err) {
        log.error('Guest session check failed', { code: err?.code });
        return res.status(503).json({ error: 'Чат тимчасово недоступний. Спробуйте ще раз.', code: 'guest_chat_unavailable' });
    }
}

function requireConfirmedGuest(req, res, next) {
    if (req.guest.confirmed) return next();
    return res.status(403).json({ error: 'Менеджер ще не підтвердив вхід.', code: 'guest_not_confirmed' });
}

router.use(requireGuestClient);

router.post('/join', joinLimiter, wrap(async (req, res) => {
    const { token } = req.body || {};
    const invite = await guests.findUsableInvite(pool, token);
    if (!invite) return linkRefused(res);
    if (invite.used) {
        // The same browser may open its own link again; for anyone else the link is spent.
        const session = readCookie(req, cookieName(invite.id));
        const guest = session && await guests.loadSession(pool, invite.id, session);
        return guest ? res.json({ id: invite.id, ...sessionView(guest) }) : linkRefused(res);
    }
    if (req.body.name === undefined) return res.json({ state: 'name_required' });
    const name = guests.cleanName(req.body.name);
    if (!name) return res.status(400).json({ error: `Вкажіть ім’я: від 2 до ${guests.MAX_NAME_LENGTH} символів.`, code: 'guest_name_invalid' });
    const joined = await guests.redeemInvite(pool, { token, name });
    if (!joined) return linkRefused(res);
    res.cookie(cookieName(joined.id), joined.session, {
        httpOnly: true, sameSite: 'strict', path: COOKIE_PATH, secure: req.secure, expires: new Date(joined.expiresAt)
    });
    return res.status(201).json({ id: joined.id, state: 'pending', name });
}));

router.use('/:inviteId', requireGuestSession);

router.get('/:inviteId/me', (req, res) => res.json(sessionView(req.guest)));

// A waiting guest may hold the connection too: it carries only the confirmation signal.
router.get('/:inviteId/stream', wrap((req, res) => stream.openStream(res, req.guest)));

router.use('/:inviteId', requireConfirmedGuest);

router.get('/:inviteId/messages', wrap(async (req, res) => {
    const after = String(req.query.after || '0');
    if (!/^[0-9]{1,18}$/.test(after)) return res.status(400).json({ error: 'Неправильний запит.', code: 'invalid_after' });
    // History starts at the confirmation: earlier messages were not written for this guest.
    const rows = await guests.readMessages(pool, req.guest.channelId, { afterId: after === '0' ? 0 : after, since: req.guest.confirmedAt });
    res.json({ messages: rows.map(row => guests.mapGuestMessage(row, req.guest.inviteId)) });
}));

router.post('/:inviteId/messages', sendIpLimiter, sendLimiter, wrap(async (req, res) => {
    const text = guests.cleanText(req.body?.text);
    if (!text) return res.status(400).json({ error: `Напишіть повідомлення до ${guests.MAX_TEXT_LENGTH} символів.`, code: 'guest_text_invalid' });
    const row = await guests.addGuestMessage(pool, { inviteId: req.guest.inviteId, text });
    if (!row) return accessEnded(res);
    void stream.publishMessage(row);
    return res.status(201).json({ message: guests.mapGuestMessage(row, req.guest.inviteId) });
}));

router.use((_req, res) => res.status(404).json({ error: 'Не знайдено.', code: 'not_found' }));

module.exports = router;
