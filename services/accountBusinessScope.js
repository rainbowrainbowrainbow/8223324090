'use strict';

// Which businesses an account belongs to and which accounts an account manager
// may see or change. Composes the existing membership rules; adds no new one.

const { BUSINESS_CONTEXTS, DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { businessRecipientSql } = require('./businessUserAccess');
const { resolveAuthBusinessContext } = require('./authBusinessProfile');

const ACCOUNT_COLUMNS = `id, username, role, is_active, extra_roles, page_allowlist, page_denylist,
    action_allowlist, action_denylist, business_contexts, default_business_context`;

async function listBusinessContexts(db) {
    const { rows } = await db.query('SELECT context_key FROM businesses ORDER BY id');
    return [...new Set([...Object.keys(BUSINESS_CONTEXTS), ...rows.map(row => row.context_key)])];
}

// Map of user id to the businesses the account works in now. An account without a
// current business (waiting for access or removed from it) stays with the businesses
// recorded on the account, and without any record it belongs to Park.
async function loadAccountBusinesses(db, userIds = null, contexts = null) {
    const params = [];
    const items = (contexts || await listBusinessContexts(db)).map(context => {
        const member = businessRecipientSql(context, params, 'account_user');
        return `CASE WHEN TRUE ${member.condition} THEN ${member.businessContextRef}::text END`;
    });
    let where = '';
    if (userIds) {
        params.push(userIds.map(Number).filter(id => Number.isSafeInteger(id) && id > 0));
        where = `WHERE account_user.id = ANY($${params.length}::bigint[])`;
    }
    const { rows } = await db.query(
        `SELECT account_user.id, account_user.business_contexts AS recorded,
                ARRAY_REMOVE(ARRAY[${items.join(', ')}]::text[], NULL) AS current
         FROM users account_user ${where}`, params
    );
    return new Map(rows.map(row => {
        const recorded = row.recorded?.length ? row.recorded : [DEFAULT_BUSINESS_CONTEXT];
        return [Number(row.id), new Set(row.current?.length ? row.current : recorded)];
    }));
}

/**
 * Account scope of the acting manager.
 * `canManage(user)` decides whether the actor manages accounts in one business,
 * `unrestricted` is the platform owner, who works with every account.
 */
async function loadAccountManagerScope(db, actor, { canManage, unrestricted = false, organizationBusinesses = null }) {
    if (unrestricted) {
        return { unrestricted: true, contexts: null, loadBusinesses: async () => new Map(),
            manages: () => true, sees: () => true, covers: () => true };
    }
    const contexts = await listBusinessContexts(db);
    const { rows: [account] } = await db.query(`SELECT ${ACCOUNT_COLUMNS} FROM users WHERE id = $1`, [actor.id]);
    const managed = new Set();
    for (const context of account?.is_active === false ? [] : contexts) {
        const current = account
            ? await resolveAuthBusinessContext(db, account, { headers: { 'x-business-context': context } }) : null;
        if (current && !current.scope.invalid && canManage(current.user)) managed.add(context);
    }
    if (managed.size && organizationBusinesses) {
        for (const business of await organizationBusinesses(actor, db)) managed.add(business.key);
    }
    const covers = businesses => [...businesses].every(context => managed.has(context));
    return {
        unrestricted: false,
        contexts: managed,
        loadBusinesses: userIds => loadAccountBusinesses(db, userIds, contexts),
        sees: businesses => Boolean(businesses) && [...businesses].some(context => managed.has(context)),
        manages: businesses => Boolean(businesses) && businesses.size > 0 && covers(businesses),
        covers
    };
}

/**
 * Actions on the whole database (backups, cleaning of old records) touch every business,
 * so the actor needs the same right in each of them.
 */
function requireEveryBusiness(db, action) {
    return async (req, res, next) => {
        try {
            const { canUseAction } = require('../middleware/auth');
            // The platform owner alone works outside business boundaries.
            if (canUseAction(req.user, 'events.unscoped.view')) return next();
            const scope = await loadAccountManagerScope(db, req.user, { canManage: user => canUseAction(user, action) });
            const { rows } = await db.query("SELECT context_key FROM businesses WHERE status = 'active'");
            if (scope.covers([DEFAULT_BUSINESS_CONTEXT, ...rows.map(row => row.context_key)])) return next();
            return res.status(403).json({ success: false, code: 'every_business_required',
                error: 'Ця дія зачіпає дані всіх бізнесів, тому потрібен такий самий доступ у кожному з них.' });
        } catch (error) { return next(error); }
    };
}

module.exports = { loadAccountBusinesses, loadAccountManagerScope, requireEveryBusiness };
