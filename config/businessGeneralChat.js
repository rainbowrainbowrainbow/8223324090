'use strict';

/**
 * General business chat: every business gets one «Загальний чат» with all of its active staff.
 * BUSINESS_GENERAL_CHAT_ENABLED is the quick rollback switch. Set it to false and the sync job
 * stops creating channels and changing members, and the chats disappear from channel lists and
 * stop being readable. The channels, their messages and their members stay in the database, so
 * switching the flag back on brings them back as they were.
 */
module.exports = Object.freeze({
    BUSINESS_GENERAL_CHAT_ENABLED: true,
    // The channel is found by this entity type and the business context key (migration 480).
    LINKED_ENTITY_TYPE: 'business',
    // Members added by the sync carry this marker; the sync removes only members with it.
    MEMBER_MANAGED_BY: 'business_staff',
    // Chat module id a business must have enabled to get a general chat.
    REQUIRED_MODULE: 'chat',
    // At most this many businesses are synced in one tick.
    MAX_BUSINESSES_PER_TICK: 20
});
