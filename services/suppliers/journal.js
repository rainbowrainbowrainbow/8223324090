'use strict';

const { randomUUID } = require('node:crypto');
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');

/** The person behind a request. An agent is never written down as a person. */
function userActor(user) {
    return { type: 'user', userId: Number(user.id) };
}

/** Append one line to the story of a card, a price, a need or a purchase. Runs inside the caller's transaction. */
async function record(client, event, { actor, contractorId, offerId, needId, listId, taskId, parentEventId, details = {}, businessContext = DEFAULT_BUSINESS_CONTEXT }) {
    const eventId = randomUUID();
    await client.query(
        `INSERT INTO procurement_journal (event_id, parent_event_id, business_context, event, contractor_id, offer_id, need_id,
             procurement_list_id, task_id, actor_type, actor_user_id, actor_agent_id, on_behalf_of_user_id, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [eventId, parentEventId || null, businessContext, event, contractorId || null, offerId || null, needId || null, listId || null,
            taskId || null, actor.type, actor.userId || null, actor.agentId || null, actor.onBehalfOfUserId || null, JSON.stringify(details)]
    );
    return eventId;
}

const COLUMNS = Object.freeze({ contractorId: 'contractor_id', needId: 'need_id', listId: 'procurement_list_id' });

/** The last lines about one record, newest first, with the names of people. */
async function read(db, subject, id, { limit = 50 } = {}) {
    const { rows } = await db.query(
        `SELECT j.*, COALESCE(NULLIF(u.name, ''), u.username) AS actor_name,
                COALESCE(NULLIF(b.name, ''), b.username) AS on_behalf_of_name
           FROM procurement_journal j
           LEFT JOIN users u ON u.id = j.actor_user_id
           LEFT JOIN users b ON b.id = j.on_behalf_of_user_id
          WHERE j.${COLUMNS[subject]} = $1
          ORDER BY j.id DESC LIMIT $2`,
        [id, limit]
    );
    return rows.map(row => ({
        id: Number(row.id), eventId: row.event_id, event: row.event, at: row.created_at,
        actor: row.actor_type === 'agent' ? 'Агент' : row.actor_name || (row.actor_type === 'system' ? 'CRM' : 'Обліковий запис видалено'),
        actorType: row.actor_type, onBehalfOf: row.on_behalf_of_name || null, details: row.details || {}
    }));
}

module.exports = { read, record, userActor };
