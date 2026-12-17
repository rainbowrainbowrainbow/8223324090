'use strict';

/**
 * Event (booking) chat: staff on an event get one chat that follows the staff list.
 * EVENT_CHAT_ENABLED is the quick rollback switch: set it to false and the sync job stops
 * creating channels and changing members (existing channels and messages stay as they are).
 */
module.exports = Object.freeze({
    EVENT_CHAT_ENABLED: true,
    // Members added by the sync carry this marker; the sync removes only members with it.
    MEMBER_MANAGED_BY: 'event_staff',
    // A booking is looked at when it was created or edited within this window.
    RECENT_CHANGE_MINUTES: 20,
    // Backfill: upcoming bookings that never changed recently also get their chat, silently (no
    // message, no push), within LOOKAHEAD_DAYS and the MAX_PER_TICK budget. Set false to stop it.
    BACKFILL_ENABLED: true,
    // The backfill alone syncs at most this many bookings per tick (also capped by MAX_PER_TICK),
    // so the first run after release spreads out over several minutes.
    BACKFILL_MAX_PER_TICK: 10,
    // Bookings further in the future than this are ignored by the sync.
    LOOKAHEAD_DAYS: 60,
    // At most this many chats are synced in one tick; the rest wait for the next one.
    MAX_PER_TICK: 40
});
