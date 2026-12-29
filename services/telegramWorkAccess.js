'use strict';

// Who is writing to the Park bot and what this person may do. The rights are those of the
// linked CRM account in Park, resolved by the same rules as in the CRM; none are added here.

const { pool } = require('../db');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { managedTelegramLinkSql } = require('./telegramCrmIdentity');
const { isParkGroup } = require('./outgoingCompany');

// The number of a Telegram account is permanent, its name can pass to another person.
// Only the number identifies a CRM account; a matching name never does and records nothing.
// Once the link is managed in the CRM profile, only the number confirmed there counts.
async function findAccounts(senderId) {
    if (!senderId) return [];
    const { rows } = await pool.query(
        `SELECT id, username, name, role, is_active, extra_roles, page_allowlist, page_denylist,
                action_allowlist, action_denylist, business_contexts, default_business_context
         FROM users
         WHERE (telegram_chat_id::text = $1 AND NOT ${managedTelegramLinkSql('users.id')}) OR EXISTS (
             SELECT 1 FROM telegram_crm_bindings binding
             WHERE binding.user_id = users.id AND binding.telegram_user_id::text = $1
               AND binding.verified_at IS NOT NULL)
         ORDER BY id`,
        [String(senderId)]
    );
    return rows;
}

/**
 * `account` is the active linked account, `parkUser` is the same person with the current rights in
 * Park (null for a person who does not work there), `known` is true for any linked account, also a closed one.
 */
async function loadTelegramWorkAccess({ chatId, senderId = null }) {
    const personal = Number(chatId) > 0;
    const accounts = await findAccounts(senderId || (personal ? chatId : null));
    const active = accounts.filter(account => account.is_active !== false);
    const { resolveAuthBusinessContext } = require('./authBusinessProfile');
    let parkUser = null;
    let account = active[0] || null;
    for (const candidate of active) {
        const { user, scope } = await resolveAuthBusinessContext(pool, candidate,
            { headers: { 'x-business-context': DEFAULT_BUSINESS_CONTEXT } });
        if (scope.invalid) continue;
        account = candidate;
        parkUser = user;
        break;
    }
    const parkGroup = await isParkGroup(chatId);
    return {
        personal, parkGroup, account, parkUser, known: accounts.length > 0,
        // People of the Park group see what the group sees; a person known to have no access to Park does not.
        reads: parkUser ? personal || parkGroup : parkGroup && accounts.length === 0,
        can(action) {
            return Boolean(parkUser && (personal || parkGroup) && require('../middleware/auth').canUseAction(parkUser, action));
        },
        canManageWarehouse() {
            return Boolean(parkUser && (personal || parkGroup) && require('../middleware/auth')
                .pageCapabilityDecision(parkUser, '/warehouse', 'POST', { readOnlyRoles: ['accountant'] }).allowed);
        }
    };
}

module.exports = { findAccounts, loadTelegramWorkAccess };
