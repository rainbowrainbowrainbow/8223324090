'use strict';

/**
 * TEAM_ACCESS true: the whole team works with location rounds (owner decision, 2027-01-01).
 * TEAM_ACCESS false returns the one-person test:
 * - only the person in location_round_settings.test_user_id can open the section, and the server checks it;
 * - every round, repair and «Відновити QR» task is private to that person (see services/locationRoundTestMode.js);
 * - reminders and repair reports go only to the closed chat in location_round_settings.test_channel_id.
 *
 * Whom rounds, reminders and reports go to is chosen in /round-settings.
 */
module.exports = {
    TEAM_ACCESS: true
};
