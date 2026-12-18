'use strict';

/**
 * Chat pilot flag (package 2: chat and PWA).
 *
 * New chat behaviour is on for every user (owner decision, 2026-12-17): PILOT_FOR_EVERYONE
 * is true. It stays as the rollback switch: set it to false to limit the new behaviour
 * to the logins in PILOT_LOGINS again. Bug and security fixes never depend on it.
 * The flag is a UI rollout switch, never an access control: it must not decide what
 * a user may read or do.
 *
 * API (shared by chat streams):
 *   isChatPilotUser(user)  -> boolean; true for everyone while PILOT_FOR_EVERYONE is on.
 *   isListedPilotLogin(user) -> boolean; the login is in PILOT_LOGINS (used on rollback).
 *   getChatFeatures(user)  -> { pilot: boolean, features: { <name>: boolean } }
 *   CHAT_PILOT_FEATURES    -> the feature names; every one is on for pilot users.
 *
 * The client reads it from GET /api/chat/features (routes/chat.js) and must treat a
 * failed request as "pilot off".
 *
 * To add a feature: add its name to CHAT_PILOT_FEATURES and read
 * `features.<name>` on the client. To add a pilot user: add the login below.
 */

const PILOT_FOR_EVERYONE = true;

// Logins (users.username), compared trimmed and case-insensitively.
const PILOT_LOGINS = Object.freeze([
    // QA test accounts (the *_USER values of the local QA secrets file).
    'codex_verifier',
    'codex.qa',
    'test.manager',
    'test.animator',
    'test.accountant',
    'test.admin',
    // Owner's pilot staff.
    'Sergey',
    'Anna'
]);

const CHAT_PILOT_FEATURES = Object.freeze([
    // Stream A: visible send states, one automatic retry, copy/retry buttons.
    'reliableSendUi',
    // Stream A: open a channel at the first unread message with a divider.
    'openAtFirstUnread',
    // Stream A: keep the reading position and show "New (N)" instead of jumping.
    'newMessagesPill',
    // Stream A: read recent channel history without a network.
    'offlineHistory',
    // Stream G: built-in sticker/GIF catalog picker with Ukrainian search; sends catalog IDs
    // and refuses outside sticker image links for new messages.
    'mediaCatalog'
]);

const pilotLoginSet = new Set(PILOT_LOGINS.map((login) => login.trim().toLowerCase()));

function isListedPilotLogin(user) {
    const login = String(user?.username || '').trim().toLowerCase();
    return Boolean(login) && pilotLoginSet.has(login);
}

function isChatPilotUser(user) {
    if (PILOT_FOR_EVERYONE) return true;
    return isListedPilotLogin(user);
}

function getChatFeatures(user) {
    const pilot = isChatPilotUser(user);
    const features = {};
    for (const name of CHAT_PILOT_FEATURES) features[name] = pilot;
    return { pilot, features };
}

module.exports = {
    PILOT_FOR_EVERYONE,
    PILOT_LOGINS,
    CHAT_PILOT_FEATURES,
    isChatPilotUser,
    isListedPilotLogin,
    getChatFeatures
};
