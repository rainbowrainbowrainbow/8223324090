'use strict';

/**
 * Checklist KPI reminder: the optional post to a shared (general) chat.
 *
 * It is OFF on purpose. Chat channels have no business owner today: the only shared channel is
 * the global default one, which every business uses. Until a per-business general chat exists
 * (a separate Red item), switching this on would show one business's checklist names in the
 * chat of another. Set GENERAL_CHAT_ENABLED to true only after a per-business channel exists and
 * GENERAL_CHAT_SLUG points at it.
 */
module.exports = Object.freeze({
    GENERAL_CHAT_ENABLED: false,
    // Slug of the existing global team channel (migration 030). Used only when enabled.
    GENERAL_CHAT_SLUG: 'команда'
});
