'use strict';

/**
 * Automatic tasks get a responsible person from the shift schedule.
 *
 * SHIFT_TASK_OWNERS_ENABLED is the rollback switch: set it to false and automatic tasks are
 * created without a person again, and booking preparation tasks stop following the booking.
 * Tasks that already have an owner keep it.
 *
 * The profession lists choose who is asked to do the work, in order. They never decide access.
 */
const SHIFT_TASK_OWNERS_ENABLED = true;

// The room must be ready this long before the event starts (owner decision, 2026-12-26).
const ROOM_READY_LEAD_MINUTES = 60;

const DUTY_PROFESSIONS = Object.freeze(['admin', 'manager']);
const ROOM_PREPARATION_PROFESSIONS = Object.freeze(['waiter', ...DUTY_PROFESSIONS]);
const CLEANING_PROFESSIONS = Object.freeze(['cleaner', ...DUTY_PROFESSIONS]);

module.exports = {
    SHIFT_TASK_OWNERS_ENABLED,
    ROOM_READY_LEAD_MINUTES,
    DUTY_PROFESSIONS,
    ROOM_PREPARATION_PROFESSIONS,
    CLEANING_PROFESSIONS
};
