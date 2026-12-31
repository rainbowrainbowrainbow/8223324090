'use strict';

/**
 * A record belongs to one company, and the work of an agent stays inside its own. The right to open a section says nothing about whose
 * records are in it, so the gateway asks for the company of the record itself twice: before an action, for every record it names, and
 * after it, for every record its answer comes from. An action that forgets the company in its SQL is stopped here, not in a review.
 */
const { loadPerson } = require('./people');

// Records that carry their company. The names of tables are written here and never come from an agent.
const TABLES = Object.freeze({ agent: 'ai_agents', task: 'tasks', warehouse_location: 'warehouse_locations', warehouse_stock: 'warehouse_stock' });

/** The first of these records that is not of this company, or null. A record that does not exist gets the same answer, so a number tells nothing. */
async function findForeignRecord(db, { action, businessContext, records }) {
    const byType = new Map();
    for (const record of records) {
        // «search», «open» or a role name a list and no record.
        if (!/^\d{1,10}$/.test(String(record?.id ?? ''))) continue;
        byType.set(record.type, (byType.get(record.type) || new Set()).add(Number(record.id)));
    }
    for (const [type, set] of byType) {
        const ids = [...set];
        if (type === 'person') {
            for (const id of ids) if (!await loadPerson(db, id, businessContext)) return { type, id };
        } else if (TABLES[type]) {
            const { rows } = await db.query(`SELECT id FROM ${TABLES[type]} WHERE id = ANY($1::bigint[]) AND COALESCE(business_context, 'event_genix') = $2`, [ids, businessContext]);
            const own = new Set(rows.map(row => Number(row.id)));
            const foreign = ids.find(id => !own.has(id));
            if (foreign) return { type, id: foreign };
        } else if (!action.businesses?.includes(businessContext)) {
            // A record without a mark of its company may be touched only by an action that is written for this company.
            return { type, id: ids[0] };
        }
    }
    return null;
}

/** Whether such a record exists in any company. The journal of refusals keeps the number of a real record and no number an agent made up. */
async function recordExists(db, { type, id }) {
    const table = type === 'person' ? 'users' : TABLES[type];
    if (!table || !/^\d{1,10}$/.test(String(id ?? ''))) return false;
    return (await db.query(`SELECT 1 FROM ${table} WHERE id = $1::bigint`, [id])).rowCount > 0;
}

module.exports = { findForeignRecord, recordExists };
