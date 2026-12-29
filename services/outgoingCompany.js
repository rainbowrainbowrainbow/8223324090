'use strict';

// One check before every message that leaves the CRM: the company the message comes from (the business of
// the rule, event or record) has to be the company the group or the recipient belongs to. Every sender names
// `company`; without it nothing goes to a group. The senders of services/telegram.js apply the check themselves.
// tests/outgoing-company-surface.test.js fails when a new place sends without naming the company.

const { pool } = require('../db');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { parseTelegramAddress } = require('./telegramDirectory');
const { createLogger } = require('../utils/logger');

const log = createLogger('OutgoingCompany');

const PARK_GROUP_SETTINGS = ['telegram_chat_id', 'telegram_animator_chat_id', 'cert_director_chat_id', 'auto_report_chat_id',
    'backup_chat_id', 'telegram_directory_approval', 'telegram_directory_digest', 'telegram_directory_reminder',
    'telegram_directory_certificate_batch'];
// TEMPORARY, until the owner decides where these notices go: remove a line and the company falls under the common rule.
// Only notices the CRM writes itself (bookings, tasks, deposits, common events) use it, with `standardNotice`.
// Texts, own rules, manual events and designs never do, and a new company is not added here.
const STANDARD_NOTICE_PAIRS = Object.freeze([
    { company: 'dar', groupOf: DEFAULT_BUSINESS_CONTEXT },
    { company: 'maysternya_doli', groupOf: DEFAULT_BUSINESS_CONTEXT },
    { company: 'crm', groupOf: DEFAULT_BUSINESS_CONTEXT }
]);
const TEXT_METHODS = /^(send|copy|forward|editMessage(Text|Caption|Media)$)/;

// Personal chats have a plain positive number. Anything else is a group or a channel.
function isPersonalChat(chatId) {
    return /^[1-9]\d*$/.test(String(chatId ?? '').trim());
}

async function isParkGroup(chatId) {
    if (chatId === null || chatId === undefined || isPersonalChat(chatId)) return false;
    const wanted = String(chatId).trim();
    const { getConfiguredChatId } = require('./telegram');
    if (String(await getConfiguredChatId()) === wanted) return true;
    const { rows } = await pool.query('SELECT value FROM settings WHERE key = ANY($1)', [PARK_GROUP_SETTINGS]);
    return rows.some(({ value }) => (parseTelegramAddress(value)?.chatId || String(value)) === wanted);
}

// The bot of Park is added only to groups of Park. A company with an own bot owns the other groups of that bot.
async function chatOwner(chatId, botCompany) {
    if (isPersonalChat(chatId)) return null;
    if (!botCompany || botCompany === DEFAULT_BUSINESS_CONTEXT) return DEFAULT_BUSINESS_CONTEXT;
    return await isParkGroup(chatId) ? DEFAULT_BUSINESS_CONTEXT : botCompany;
}

function sendsStandardNotices(company, groupOf = DEFAULT_BUSINESS_CONTEXT) {
    return company === groupOf || STANDARD_NOTICE_PAIRS.some(pair => pair.company === company && pair.groupOf === groupOf);
}

function refusal(company) {
    log.warn('Message to another company was not sent', { company: company || 'not named' });
    return { ok: false, error_code: 403, reason: 'other_company', description: 'The recipient belongs to another company' };
}

/**
 * Null when the message may go, otherwise the answer for the sender.
 * `recipientCompany` names the owner of a personal recipient, for example of a contractor.
 * `standardNotice` marks a notice of the CRM itself, see STANDARD_NOTICE_PAIRS.
 */
async function refuseOtherCompany({ company, chatId, method = 'sendMessage', botCompany = null, recipientCompany = null, standardNotice = false }) {
    if (!TEXT_METHODS.test(method)) return null;
    const owner = recipientCompany || await chatOwner(chatId, botCompany);
    if (!owner || owner === company) return null;
    return standardNotice === true && !recipientCompany && sendsStandardNotices(company, owner) ? null : refusal(company);
}

// The chat, the common Telegram group, the print queue and the contractors are records of Park.
function ruleActionWritesToPark(action) {
    if (['chat_message', 'escalate', 'create_print_job', 'telegram_group', 'notify_contractor'].includes(action?.type)) return true;
    return action?.type === 'send_telegram' && action.use_customer_chat !== true && !isPersonalChat(action.chat_id);
}

// A common rule belongs to Park; a rule with any mark of another company is a rule of that company.
function isParkRule(rule) {
    const parse = value => { try { return typeof value === 'string' ? JSON.parse(value) : value; } catch { return null; } };
    const actions = parse(rule?.actions);
    const holders = [rule, parse(rule?.conditions), ...(Array.isArray(actions) ? actions : [])];
    return Boolean(rule) && holders.flatMap(item => [item?.business_context, item?.businessContext])
        .every(mark => mark === null || mark === undefined || mark === DEFAULT_BUSINESS_CONTEXT);
}

// Whether a rule of this company would send something to Park. The send itself is checked again.
function ruleWritesToPark(company, actions) {
    return company !== DEFAULT_BUSINESS_CONTEXT && Array.isArray(actions) && actions.some(ruleActionWritesToPark);
}

module.exports = {
    DEFAULT_BUSINESS_CONTEXT, STANDARD_NOTICE_PAIRS, isParkGroup, isParkRule, isPersonalChat, refuseOtherCompany,
    ruleActionWritesToPark, ruleWritesToPark, sendsStandardNotices
};
