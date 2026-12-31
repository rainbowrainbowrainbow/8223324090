'use strict';

/**
 * After a purchase has moved: those who approve get their personal card at once, and the cards that are already open ask again.
 * The purchase itself is saved by then, so a fault here is only written down; the job of every minute tries again.
 */
const { createLogger } = require('../../utils/logger');

const log = createLogger('SupplierNotices');

async function announce(db, { listId, needId }) {
    const personal = require('../chatCards/personal');
    const kinds = Object.keys(require('../chatCards/personalPurchase'));
    await personal.collectCards(db, kinds);
    await personal.deliverWaiting(db);
    const { rows } = await db.query(
        `SELECT DISTINCT card.kind, card.subject_key FROM chat_personal_cards card
           JOIN procurement_lists list ON card.subject_key LIKE list.id || ':%' AND (list.id = $2::int OR list.id = (SELECT procurement_list_id FROM procurement_needs WHERE id = $3::bigint))
          WHERE card.kind = ANY($1)`, [kinds, listId, needId]);
    for (const row of rows) await personal.announceSubject(db, row.kind, row.subject_key);
}

/** Call it after the commit; it never throws. A change of a need reaches its purchase as well. */
function announceSoon({ listId = null, needId = null }) {
    announce(require('../../db').pool, { listId, needId }).catch(error => log.warn(`Personal cards of a purchase: ${error.message}`));
}

module.exports = { announce, announceSoon };
