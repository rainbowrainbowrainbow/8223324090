'use strict';

/**
 * «Беру» for a lead: the database decides the single winner.
 *
 * One conditional UPDATE (`assigned_to IS NULL`) is the whole race. Postgres row-locks the
 * lead for the statement, so when two managers press at the same moment the second UPDATE
 * waits, re-checks the condition against the committed row and matches nothing. No client
 * timers, no read-then-write. A repeated press by the winner is answered as success.
 */

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');

const TAKE_RESULT = Object.freeze({
    TAKEN: 'taken',
    ALREADY_MINE: 'already_mine',
    TAKEN_BY_OTHER: 'taken_by_other',
    NOT_FOUND: 'not_found'
});

function positiveInt(value) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * @param {{query: Function}} db pool or client
 * @param {{leadId: number|string, userId: number|string, businessContext?: string}} input
 * @returns {Promise<{result: string, leadId: number, ownerId?: number, ownerName?: string}>}
 */
async function takeLead(db, { leadId, userId, businessContext } = {}) {
    const id = positiveInt(leadId);
    const actorId = positiveInt(userId);
    if (!id || !actorId) return { result: TAKE_RESULT.NOT_FOUND, leadId: id || 0 };
    const context = businessContext || DEFAULT_BUSINESS_CONTEXT;

    const won = await db.query(
        `UPDATE leads
            SET assigned_to = $1
          WHERE id = $2
            AND COALESCE(business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $3
            AND archived_at IS NULL
            AND assigned_to IS NULL
        RETURNING id, assigned_to`,
        [actorId, id, context]
    );
    if (won.rows.length) return { result: TAKE_RESULT.TAKEN, leadId: id, ownerId: actorId };

    // The UPDATE matched nothing: find out why (missing, archived, or somebody was first).
    const current = await db.query(
        `SELECT l.id, l.assigned_to, COALESCE(NULLIF(u.name, ''), u.username) AS owner_name
           FROM leads l
           LEFT JOIN users u ON u.id = l.assigned_to
          WHERE l.id = $1
            AND COALESCE(l.business_context, '${DEFAULT_BUSINESS_CONTEXT}') = $2
            AND l.archived_at IS NULL
          LIMIT 1`,
        [id, context]
    );
    const row = current.rows[0];
    if (!row) return { result: TAKE_RESULT.NOT_FOUND, leadId: id };
    const ownerId = positiveInt(row.assigned_to);
    if (ownerId === actorId) return { result: TAKE_RESULT.ALREADY_MINE, leadId: id, ownerId };
    if (ownerId) {
        return {
            result: TAKE_RESULT.TAKEN_BY_OTHER,
            leadId: id,
            ownerId,
            ownerName: row.owner_name || ''
        };
    }
    // Released between the two statements: tell the caller to press again instead of guessing.
    return { result: TAKE_RESULT.TAKEN_BY_OTHER, leadId: id, ownerId: null, ownerName: '' };
}

function takeLoserMessage(outcome) {
    const name = String(outcome?.ownerName || '').trim();
    return name ? `Уже взяв(ла) ${name}` : 'Лід уже взято';
}

module.exports = { takeLead, takeLoserMessage, TAKE_RESULT };
