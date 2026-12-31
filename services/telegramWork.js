'use strict';

/**
 * One switch for the working side of the Telegram bot: its commands, its buttons and every
 * notice that CRM used to send to employees, groups and contractors.
 *
 * To bring it back, set TELEGRAM_WORK_ENABLED to true here and TELEGRAM_WORK_ON in js/config.js.
 * Nothing else was removed: the code, the settings and the stored data are intact.
 * TELEGRAM_WORK=on turns the server side on for one process; the tests of the old code use it.
 *
 * Off means default deny: a send goes out only when its caller names one of KEPT_PURPOSES.
 */
const TELEGRAM_WORK_ENABLED = false;

const KEPT_PURPOSES = Object.freeze({
    CUSTOMER: 'customer',       // correspondence with customers, leads and their ratings
    BACKUP: 'backup',           // the database copy outside of the server and the alert about its failure
    CREDENTIALS: 'credentials', // the secure handoff of a login, part of the sign-in area
    SANTA: 'santa'              // the Secret Santa game, which lives in its own bot
});
const KEPT = new Set(Object.values(KEPT_PURPOSES));

const TELEGRAM_OFF = Object.freeze({ ok: false, reason: 'telegram_off', description: 'Telegram work notices are switched off' });
const TELEGRAM_OFF_ERROR = 'Надсилання в Telegram вимкнено.';

function isTelegramWorkOn() {
    return TELEGRAM_WORK_ENABLED || process.env.TELEGRAM_WORK === 'on';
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
    isCustomerUpdate,
    isTelegramWorkOn,
    requireTelegramWork,
    telegramWorkRefusal
};
