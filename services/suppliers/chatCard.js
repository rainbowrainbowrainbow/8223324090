'use strict';

/**
 * «Що з моїм повідомленням?»: the card under the chat message that a need came from. Everybody who reads the chat sees what is bought
 * and where it is now; no supplier, sum or reason. A link gets only a person who works with purchases. Spec: docs/specs/suppliers.md, stage 5
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('../businessContext');
const { createLogger } = require('../../utils/logger');
const { can, moduleOpen, sectionOpen } = require('../agentWork/people');
const { getKyivDateStr } = require('../booking');
const records = require('../chatCards/records');
const { MANAGE_RIGHT } = require('./policy');

const log = createLogger('SupplierChatCard');
const KIND = 'purchase_need';
const BEFORE_ORDER = { waiting: 'Закупівля чекає погодження', approved: 'Погоджено, замовляємо' };

/** In the transaction that writes the source. A message that already has a card, for example of its booking, keeps it. */
async function attach(client, messageId) {
    await client.query(
        `WITH card AS (INSERT INTO chat_record_cards (message_id, kind, record_id) VALUES ($1::int, $2, $1::int::text) ON CONFLICT (message_id) DO NOTHING RETURNING message_id)
         UPDATE chat_messages message SET metadata = COALESCE(message.metadata, '{}'::jsonb) || $3::jsonb FROM card WHERE message.id = card.message_id`,
        [messageId, KIND, JSON.stringify({ recordCard: { kind: KIND } })]);
}

const dayText = day => new Date(day + 'T00:00:00Z').toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });

/** One line for the people of the chat. `state` chooses the icon: 'open', 'done' or 'dropped'. */
function lineOf(need, today = getKyivDateStr()) {
    const { purchase } = need;
    const service = need.kind === 'service';
    if (need.status === 'cancelled') return { state: 'dropped', text: service ? 'Вирішили не замовляти' : 'Вирішили не купувати' };
    if (need.status === 'closed') return { state: 'done', text: purchase?.state !== 'delivered' ? 'Закрито без закупівлі' : service ? 'Виконано' : 'Отримано' };
    if (!purchase || purchase.state === 'cancelled') return { state: 'open', text: service ? 'Записано, шукаємо виконавця' : 'Записано, шукаємо постачальника' };
    if (['ordered', 'partial'].includes(purchase.state)) {
        const day = /^\d{4}-\d{2}-\d{2}$/.test(purchase.expectedOn || '') ? purchase.expectedOn : null;
        const when = !day ? '' : day < today ? `, мало бути ${dayText(day)}` : `, чекаємо ${dayText(day)}`;
        return { state: 'open', text: (purchase.state === 'partial' ? 'Приїхала частина' : 'Замовлено') + when };
    }
    return { state: 'open', text: BEFORE_ORDER[purchase.state] || (service ? 'Готуємо замовлення' : 'Готуємо закупівлю') };
}

const worksWithPurchases = user => can(user, MANAGE_RIGHT) && moduleOpen(user, DEFAULT_BUSINESS_CONTEXT, 'warehouse')
    && sectionOpen(user, DEFAULT_BUSINESS_CONTEXT, 'contractors_procurement');

/** One message may be about several things: «закінчуються капці й шампунь». */
async function view(db, user, card) {
    const needs = await require('./needs').needsOfMessage(db, card.message_id);
    if (!needs.length) return records.CLOSED;
    const link = worksWithPurchases(user);
    return { state: 'active', needs: needs.map(need => ({ title: need.title, ...lineOf(need), ...(link ? { url: '/warehouse#needs/' + need.id } : {}) })) };
}

/** Tells the open chats to ask again. Only numbers travel. */
function announceSoon({ needId = null, listId = null }) {
    records.announceMessages(require('../../db').pool,
        `card.kind = '${KIND}' AND card.message_id IN (SELECT source.chat_message_id FROM procurement_need_sources source
            JOIN procurement_needs need ON need.id = source.need_id WHERE need.id = $1::bigint OR need.procurement_list_id = $2::int)`, [needId, listId])
        .catch(error => log.warn(`Need card refresh failed: ${error.message}`));
}

/** Router guard of /api/procurement: whatever was saved about a need or a purchase reaches its messages, and those who approve, at once. */
function announceSaved(req, res, next) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const [, first, second] = /^\/([^/]+)(?:\/(\d+))?/.exec(req.path) || [];
        res.once('finish', () => {
            if (res.statusCode >= 300) return;
            const needId = Number(first === 'needs' ? second || res.locals.needId : 0);
            const listId = Number(first === 'orders' ? second : first);
            if (!needId && !listId) return;
            const changed = { needId: needId || null, listId: listId || null };
            announceSoon(changed);
            require('./notices').announceSoon(changed);
        });
    }
    next();
}

module.exports = { announceSaved, announceSoon, attach, lineOf, view, worksWithPurchases };
