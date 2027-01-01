'use strict';

// A separate copy is a database prepared by scripts/prepare-clean-install.js for one buyer.
// Startup reads its installation profile once (db/index.js). An ordinary database has no
// profile, so the flag stays false there and nothing that depends on it runs.
let separateCopy = false;

function setSeparateCopy(value) {
    separateCopy = value === true;
}

function isSeparateCopy() {
    return separateCopy;
}

/**
 * Old records carry no company, so they are safe to show only while there is exactly one company
 * they can belong to. Read on every request: a second company closes the sections again at once.
 * Companies of every status count, because an archived company may own records too.
 */
async function hasOnlyCompany(db) {
    if (!separateCopy) return false;
    const { rows } = await db.query(
        `SELECT (SELECT COUNT(*) FROM organizations)::int AS organizations,
                (SELECT COUNT(*) FROM businesses)::int AS businesses`);
    return rows[0]?.organizations === 1 && rows[0]?.businesses === 1;
}

module.exports = { setSeparateCopy, isSeparateCopy, hasOnlyCompany };
