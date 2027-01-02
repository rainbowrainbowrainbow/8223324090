'use strict';

/**
 * One switch for the working side of the Telegram bot: its commands, its buttons and every
 * notice that CRM used to send to employees, groups and contractors.
 *
 * To bring it back, set TELEGRAM_WORK_ENABLED to true here and TELEGRAM_WORK_ON in js/config.js.
 * Turning work back on does not release stored notifications.
 * TELEGRAM_WORK=on turns the server side on for one process; the tests of the old code use it.
 *
 * The database copy for Telegram is off as well; GET /api/backup/download stays for a copy by hand.
 *
 * Off means default deny: a send goes out only when its caller names one of KEPT_PURPOSES.
 */
const TELEGRAM_WORK_ENABLED = false;

// A boot identifier is not a credential. It needs a separate, durable company
// grant after operator drain. Restart and OFF retire this process's generation.
// No application route issues grants or promotes an older notification.
let queueEpoch = (TELEGRAM_WORK_ENABLED || process.env.TELEGRAM_WORK === 'on')
    ? require('node:crypto').randomUUID() : null;

function telegramQueueEpoch() {
    return isTelegramWorkOn() ? queueEpoch : null;
}

function currentQueueWorker(epoch) {
    return typeof epoch === 'string' && epoch === telegramQueueEpoch();
}

// Only called on authenticated delivery traffic. A stale consumer invalidates
// the whole process, even for subsequent calls carrying the correct ID.
// Late result endpoints remain available to reconcile prior claims.
function observeQueueWorker(epoch) {
    if (!currentQueueWorker(epoch)) queueEpoch = null;
    return epoch;
}

// inspect must read the exact company grant via telegram_queue_open (575).
// Its FOR SHARE lock orders handoff against a concurrent grant revocation.
// Only synchronous initiation belongs here. Never await a remote response
// under the lock or mistake a cleanup failure for a failed provider send.
async function startQueueHandoff(pool, epoch, inspect, start) {
    if (!currentQueueWorker(epoch)) return false;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout = '8s'");
        await client.query("SET LOCAL lock_timeout = '3s'");
        if (!currentQueueWorker(epoch)) return false;
        const approved = await inspect(client);
        if (!approved || !currentQueueWorker(epoch)) return false;
        start(approved);
        return true;
    } finally {
        // This separate transaction only reads and locks. Claims already committed.
        let discard;
        try { await client.query('ROLLBACK'); } catch (error) { discard = error; }
        client.release(discard);
    }
}

const KEPT_PURPOSES = Object.freeze({
    CUSTOMER: 'customer',       // correspondence with customers, leads and their ratings
    CREDENTIALS: 'credentials', // the secure handoff of a login, part of the sign-in area
    SANTA: 'santa'              // the Secret Santa game, which lives in its own bot
});
const KEPT = new Set(Object.values(KEPT_PURPOSES));

const TELEGRAM_OFF = Object.freeze({ ok: false, reason: 'telegram_off', description: 'Telegram work notices are switched off' });
const TELEGRAM_OFF_ERROR = 'Надсилання в Telegram вимкнено.';

function isTelegramWorkOn() {
    const on = TELEGRAM_WORK_ENABLED || process.env.TELEGRAM_WORK === 'on';
    if (!on) queueEpoch = null;
    return on;
}

/** The quiet answer for a send that must not go out, or null when it may. */
function telegramWorkRefusal(options = {}) {
    return isTelegramWorkOn() || KEPT.has(options?.purpose) ? null : { ...TELEGRAM_OFF };
}

/** For buttons of CRM that promise a message in Telegram: an honest refusal instead of a false success. */
function requireTelegramWork(_req, res, next) {
    if (isTelegramWorkOn()) return next();
    return res.status(409).json({ success: false, reason: 'telegram_off', code: 'TELEGRAM_OFF', error: TELEGRAM_OFF_ERROR });
}

/** An update that belongs to a customer: a private text that is no command, or a rating of an event. */
function isCustomerUpdate(update = {}) {
    if (update.callback_query) return /^(nps|review):/.test(String(update.callback_query.data || ''));
    const message = update.message;
    return message?.chat?.type === 'private' && typeof message.text === 'string' && !message.text.startsWith('/');
}

module.exports = {
    KEPT_PURPOSES,
    TELEGRAM_OFF_ERROR,
    TELEGRAM_WORK_ENABLED,
    telegramQueueEpoch, currentQueueWorker, observeQueueWorker, startQueueHandoff,
    isCustomerUpdate,
    isTelegramWorkOn,
    requireTelegramWork,
    telegramWorkRefusal
};
