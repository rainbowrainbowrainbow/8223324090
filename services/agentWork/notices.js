'use strict';

/**
 * After the work has moved: open pages of the chat ask again, the person who has to decide gets a personal card,
 * and so do directors when the CRM has stopped something dangerous.
 * The work itself is already saved, so a fault here is only written down; the next minute tries again.
 */
const { createLogger } = require('../../utils/logger');

const log = createLogger('AgentWorkNotices');
const quietly = async (name, work) => { try { await work(); } catch (error) { log.warn(`${name}: ${error.message}`); } };

async function afterChange(db) {
    await quietly('Status in the chat', () => require('./groupCard').announce(db));
    await quietly('Personal cards', async () => {
        const personal = require('../chatCards/personal');
        await personal.collectCards(db, ['agent_work', 'agent_safety']);
        await personal.deliverWaiting(db);
    });
}

module.exports = { afterChange };
