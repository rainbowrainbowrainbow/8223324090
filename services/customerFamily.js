'use strict';

/**
 * Cards of one family. Records are always linked by id; an equal phone inside one business
 * only keeps the calls from reaching the same number twice. Nothing on the cards changes.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { normalizedPhoneSql, validPhoneSql } = require('./phone');

// A number on more cards is the park's own or a stub: those cards are strangers to each other.
const MAX_FAMILY_CARDS = 3;

function sameBusinessSql(alias, contextParam) {
    return `COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = ${contextParam}`;
}

/** The number to compare cards by, or NULL. Nine equal digits are a stub, not a phone. */
function familyPhoneSql(alias) {
    const phone = normalizedPhoneSql(`${alias}.phone`);
    return `(CASE WHEN ${validPhoneSql(`${alias}.phone`)} AND ${phone} !~ '^380([0-9])\\1{8}$' THEN ${phone} END)`;
}

/**
 * All cards of the business with their family: the shared phone, or the card itself.
 * Needs the whole business to count the cards, so read it once per query, as a CTE.
 */
function familyCardsSql(contextParam) {
    return `SELECT id, name, phone, instagram, archived_at,
            CASE WHEN COUNT(*) FILTER (WHERE archived_at IS NULL) OVER (PARTITION BY family_phone) <= ${MAX_FAMILY_CARDS}
                THEN COALESCE(family_phone, 'card:' || id) ELSE 'card:' || id END AS family
        FROM (SELECT c.id, c.name, c.phone, c.instagram, c.archived_at, ${familyPhoneSql('c')} AS family_phone
              FROM customers c WHERE ${sameBusinessSql('c', contextParam)}) numbered`;
}

/** The family of one card: its key and card ids; null when the card is not in this business. */
async function findFamily(query, { businessContext, customerId }) {
    const { rows } = await query.query(
        `WITH cards AS MATERIALIZED (${familyCardsSql('$2')})
         SELECT id, family, archived_at IS NOT NULL AS archived FROM cards
         WHERE family = (SELECT family FROM cards WHERE id = $1) ORDER BY id`, [customerId, businessContext]
    );
    if (!rows.length) return null;
    return {
        key: rows[0].family, allIds: rows.map(row => Number(row.id)),
        customerIds: rows.filter(row => !row.archived).map(row => Number(row.id))
    };
}

module.exports = { familyPhoneSql, familyCardsSql, sameBusinessSql, findFamily };
