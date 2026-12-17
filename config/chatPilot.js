'use strict';

/**
 * Chat pilot flag (package 2: chat and PWA).
 *
 * New chat behaviour ships first to the logins listed in PILOT_LOGINS. Bug and
 * security fixes never wait for this flag; it only gates visible behaviour changes.
 * Turning the pilot on for everyone is a later release that sets PILOT_FOR_EVERYONE.
 * The flag is a UI rollout switch, never an access control: it must not decide what
 * a user may read or do.
 *
 * API (shared by chat streams):
 *   isChatPilotUser(user)  -> boolean; user is a req.user-like object with `username`.
 *   getChatFeatures(user)  -> { pilot: boolean, features: { <name>: boolean } }
 *   CHAT_PILOT_FEATURES    -> the feature names; every one is on for pilot users.
 *
 * The client reads it from GET /api/chat/features (routes/chat.js) and must treat a
 * failed request as "pilot off".
 *
 * To add a feature: add its name to CHAT_PILOT_FEATURES and read
 * `features.<name>` on the client. To add a pilot user: add the login below.
 */

const PILOT_FOR_EVERYONE = false;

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
    // Stream D: «Беру» button on a lead; the database picks one owner.
    'leadTake',
    // Stream D: a task made from a chat message is one record per message and creator.
    'messageTaskOnce',
    // Stream D: KPI reminder one hour before the deadline as a chat card.
    'kpiChatReminder'
]);

const pilotLoginSet = new Set(PILOT_LOGINS.map((login) => login.trim().toLowerCase()));

function isChatPilotUser(user) {
    if (PILOT_FOR_EVERYONE) return true;
    const login = String(user?.username || '').trim().toLowerCase();
    return Boolean(login) && pilotLoginSet.has(login);
}

function getChatFeatures(user) {
    const pilot = isChatPilotUser(user);
    const features = {};
    for (const name of CHAT_PILOT_FEATURES) features[name] = pilot;
    return { pilot, features };
}

module.exports = {
    PILOT_LOGINS,
    CHAT_PILOT_FEATURES,
    isChatPilotUser,
    getChatFeatures
};
