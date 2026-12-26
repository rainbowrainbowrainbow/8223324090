'use strict';

/**
 * Signals before a deadline and about an overdue task (services/taskOverdueSignals.js).
 *
 * mode: 'off'  - the job does nothing;
 *       'log'  - every signal is recorded in task_overdue_signals, nobody gets a message;
 *       'send' - the message goes to the person's CRM chat.
 * Before 'send': compare the journal with the live `task.overdue` notification rules, so that
 * one overdue task does not reach the same person twice.
 */
const MODE = 'log';

// Marks before the deadline for the person who does the task.
const OWNER_LEAD_MINUTES = Object.freeze([60, 30, 10]);

// An ordinary task reaches the person on duty after this much overdue working time (owner decision, 2026-12-26).
const DUTY_WORKING_MINUTES = 120;

// A signal that could not go out on time is dropped, so old overdue tasks never fire in bulk.
const DUTY_FRESH_MINUTES = 60;

module.exports = { MODE, OWNER_LEAD_MINUTES, DUTY_WORKING_MINUTES, DUTY_FRESH_MINUTES };
