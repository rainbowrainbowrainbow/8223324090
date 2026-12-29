'use strict';

/**
 * Cards of one family. Records are always linked by id; an equal phone inside one business
 * only keeps the calls from reaching the same number twice. Nothing on the cards changes.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { normalizedPhoneSql, validPhoneSql } = require('./phone');

/** Same value = same family. A card without a usable phone is a family of its own. */
function familyKeySql(alias) {
    return `(CASE WHEN ${validPhoneSql(`${alias}.phone`)} THEN ${normalizedPhoneSql(`${alias}.phone`)} ELSE 'card:' || ${alias}.id END)`;
}

function sameBusinessSql(alias, contextParam) {
    return `COALESCE(${alias}.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = ${contextParam}`;
}

/** Ids of the family's cards, the given one included; empty when it is not in this business. */
async function familyCustomerIds(query, { businessContext, customerId, archived = false }) {
    const { rows } = await query.query(
        `SELECT c.id FROM customers c
         WHERE ${sameBusinessSql('c', '$2')} ${archived ? '' : 'AND c.archived_at IS NULL'}
           AND ${familyKeySql('c')} = (SELECT ${familyKeySql('own')} FROM customers own WHERE own.id = $1 AND ${sameBusinessSql('own', '$2')})
         ORDER BY c.id`, [customerId, businessContext]
    );
    return rows.map(row => Number(row.id));
}

module.exports = { familyKeySql, sameBusinessSql, familyCustomerIds };
