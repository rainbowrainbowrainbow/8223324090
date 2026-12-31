'use strict';

/**
 * A person with the rights they have at this moment, read from the database and never from a session or a job record.
 * Work of an agent may wait for hours, so a dismissed or demoted person must lose it at the next step.
 */
const { canAccessBusinessContext } = require('../businessContext');
const { applyMembershipAccess, loadMembershipAccess } = require('../businessMembership');
const { resolveCapability } = require('../accountAccessPolicy');

/** The person inside this business, or null: no such account, switched off, or not a member of the business. */
async function loadPerson(db, userId, businessContext) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id) || id < 1 || !businessContext) return null;
    const { loadAuthenticatedUserAccess } = require('../../middleware/auth');
    let account;
    try {
        // This asks about the person, not about a session, so «sign out everywhere» in the past does not matter.
        account = await loadAuthenticatedUserAccess({ id, sessionIssuedAt: Number.MAX_SAFE_INTEGER }, { db, requireFresh: true });
    } catch (error) {
        if (error?.isAuthSessionError) return null;
        throw error;
    }
    const access = await loadMembershipAccess(db, account, businessContext);
    if (access.invalid || access.testDoubleUnavailable) return null;
    const person = applyMembershipAccess(account, access);
    return canAccessBusinessContext(person, businessContext) ? person : null;
}

const can = (person, action) => Boolean(person) && resolveCapability(person, action, { type: 'action' }).allowed === true;
const canOpen = (person, page) => Boolean(person) && resolveCapability(person, page, { type: 'page' }).allowed === true;

/** The first right of { page, actions } this person lacks, or null when nothing is missing. */
function missingRight(person, requires = {}) {
    if (requires.page && !canOpen(person, requires.page)) return requires.page;
    return (requires.actions || []).find(action => !can(person, action)) || null;
}

/**
 * The same gates a person meets on the page: is this module on in the business, and is an old park-only section open for them.
 * Where the CRM closes a section for a person, it is closed for the agent that works for them.
 */
const moduleOpen = (person, businessContext, module) => require('../businessModuleRegistry').userBusinessModuleState(person, businessContext, module).available === true;
function sectionOpen(person, businessContext, surface, method = 'GET') {
    const request = { user: person, method, path: '/', query: { businessContext }, headers: {}, body: {} };
    return require('../legacyBusinessSurface').legacyBusinessSurfaceAccess(request, surface).available === true;
}

const personName = person => person?.name || person?.username || '';

module.exports = { can, canOpen, loadPerson, missingRight, moduleOpen, personName, sectionOpen };
