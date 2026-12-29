'use strict';

/**
 * Location rounds run as a test. While TEAM_ACCESS is false:
 * - only the person in location_round_settings.test_user_id can open the section, and the server checks it;
 * - every round, repair and «Відновити QR» task is private to that person (see services/locationRoundTestMode.js);
 * - reminders and repair reports go only to the closed chat in location_round_settings.test_channel_id.
 *
 * TO SWITCH THE TEAM ON: set TEAM_ACCESS to true and release. Before that choose the people in /round-settings
 * (they appear there after the switch), because rounds, reminders and reports then go to them.
 */
module.exports = {
    TEAM_ACCESS: false
};
