'use strict';

const config = require('../config/locationRounds');

const META_KEY = 'locationRoundTest';

// Read each time: the switch is one value in config/locationRounds.js.
const isTestMode = () => config.TEAM_ACCESS !== true;

const isRoundTestTask = task => task?.control_meta?.[META_KEY] === true;

// For queries that send task news to people without checking who may see the task.
const notRoundTestSql = (alias = 't') => `(${alias}.control_meta->>'${META_KEY}') IS DISTINCT FROM 'true'`;

/** The only person of the test, with the closed chat, or null when the test has nobody. */
async function findTester(db, businessContext) {
    const { rows } = await db.query(
        `SELECT users.id, users.username, users.name, channel.slug AS chat_slug, channel.name AS chat_name
         FROM location_round_settings settings
         JOIN users ON users.id = settings.test_user_id AND users.is_active IS DISTINCT FROM FALSE
         LEFT JOIN chat_channels channel ON channel.id = settings.test_channel_id
             AND channel.is_archived IS NOT TRUE AND channel.is_default IS NOT TRUE
         WHERE settings.business_context = $1`, [businessContext]);
    return rows[0] || null;
}

/** How a task of the rounds is created: for the team, or private to the tester without any notification. */
function roundTaskAudience(controlMeta = {}) {
    return isTestMode()
        ? { fields: { visibility: 'private', control_meta: { ...controlMeta, [META_KEY]: true } },
            options: { skipNotifications: true, skipHermesOutbox: true } }
        : { fields: { visibility: 'team', control_meta: controlMeta }, options: {} };
}

module.exports = { findTester, isRoundTestTask, isTestMode, notRoundTestSql, roundTaskAudience };
