'use strict';

// Who is writing to the Park bot and what this person may do. The rights are those of the
// linked CRM account in Park, resolved by the same rules as in the CRM; none are added here.

const { pool } = require('../db');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { managedTelegramLinkSql } = require('./telegramCrmIdentity');
const { parseTelegramAddress } = require('./telegramDirectory');

const PARK_GROUP_SETTINGS = ['telegram_animator_chat_id', 'telegram_directory_approval', 'telegram_directory_digest',
    'telegram_directory_reminder', 'telegram_directory_certificate_batch'];

async function isParkGroup(chatId) {
    if (!(Number(chatId) < 0)) return false;
    const { getConfiguredChatId } = require('./telegram');
    if (String(await getConfiguredChatId()) === String(chatId)) return true;
    const { rows } = await pool.query('SELECT value FROM settings WHERE key = ANY($1)', [PARK_GROUP_SETTINGS]);
    return rows.some(({ value }) => (parseTelegramAddress(value)?.chatId || String(value)) === String(chatId));
}

// The number of a Telegram account is permanent, its name is not. A name counts only
// while no personal number is recorded, and neither counts once the link is managed in the CRM profile.
async function findAccounts(senderId, username) {
    if (!senderId && !username) return [];
    const { rows } = await pool.query(
        `SELECT linked.* FROM (
            SELECT id, username, name, role, is_active, extra_roles, page_allowlist, page_denylist,
                   action_allowlist, action_denylist, business_contexts, default_business_context,
                   ($1::text IS NOT NULL AND ((telegram_chat_id::text = $1 AND NOT ${managedTelegramLinkSql('users.id')}) OR EXISTS (
                       SELECT 1 FROM telegram_crm_bindings binding
                       WHERE binding.user_id = users.id AND binding.telegram_user_id::text = $1
                         AND binding.verified_at IS NOT NULL))) AS by_number,
                   ($2::text IS NOT NULL AND COALESCE(telegram_chat_id, 0) <= 0 AND NOT ${managedTelegramLinkSql('users.id')}
                       AND LOWER(LTRIM(BTRIM(telegram_username), '@')) = LOWER($2)) AS by_name
            FROM users
         ) linked
         WHERE by_number OR by_name
         ORDER BY by_number DESC, id`,
        [senderId ? String(senderId) : null, username || null]
    );
    return rows.some(row => row.by_number) ? rows.filter(row => row.by_number) : rows;
}

/**
 * `account` is the active linked account, `parkUser` is the same person with the current rights in
 * Park (null for a person who does not work there), `known` is true for any linked account, also a closed one.
 */
async function loadTelegramWorkAccess({ chatId, senderId = null, username = null }) {
    const personal = Number(chatId) > 0;
    const accounts = await findAccounts(senderId || (personal ? chatId : null), username);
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

module.exports = { isParkGroup, loadTelegramWorkAccess };
