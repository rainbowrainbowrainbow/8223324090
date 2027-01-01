'use strict';

// One check before every message that leaves the CRM: the company the message comes from (the business of
// the rule, event or record) has to be the company the group or the recipient belongs to. Every sender names
// `company`; without it nothing goes to a group. The senders of services/telegram.js apply the check themselves.
// tests/outgoing-company-surface.test.js fails when a new place sends without naming the company.

const { pool } = require('../db');
const { BUSINESS_CONTEXTS, DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { listTelegramDirectory, parseTelegramAddress, telegramAddressKey } = require('./telegramDirectory');
const { isSeparateCopy } = require('./separateCopy');
const { createLogger } = require('../utils/logger');

const { TELEGRAM_OFF_ERROR, isTelegramWorkOn } = require('./telegramWork');
const log = createLogger('OutgoingCompany');

const PARK_GROUP_SETTINGS = ['telegram_chat_id', 'telegram_animator_chat_id', 'cert_director_chat_id', 'auto_report_chat_id',
    'backup_chat_id', 'telegram_directory_approval', 'telegram_directory_digest', 'telegram_directory_reminder',
    'telegram_directory_certificate_batch'];
// Companies whose standard notices went to the group of Park before they could have an own one. Once the group of a company
// is chosen in the settings (companyGroup), its notices go there and its line no longer applies.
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

const companyGroupKey = company => `telegram_directory_company_${company}`;

// The groups chosen for the companies of the list, null when they cannot be read.
// A group of Park never counts as a group of another company.
async function readCompanyGroups() {
    try {
        const { rows } = await pool.query('SELECT key, value FROM settings WHERE key = ANY($1)',
            [STANDARD_NOTICE_PAIRS.map(pair => companyGroupKey(pair.company))]);
        const groups = [];
        for (const { company } of STANDARD_NOTICE_PAIRS) {
            const target = parseTelegramAddress(rows.find(row => row.key === companyGroupKey(company))?.value);
            if (target && !(await isParkGroup(target.chatId))) groups.push({ company, ...target });
        }
        return groups;
    } catch (err) {
        log.warn('Groups of the companies are not available', { code: err.code });
        return null;
    }
}

// "Not chosen" and "not known" differ: without an own group the notices of a company go to Park.
async function companyGroups() {
    const groups = await readCompanyGroups();
    if (!groups) {
        throw Object.assign(new Error('Не вдалося прочитати групи компаній. Спробуйте ще раз.'), { statusCode: 503, code: 'company_groups_unavailable' });
    }
    return groups;
}

/** The group chosen for the company, null when there is none. Throws company_groups_unavailable when it is not known. */
async function companyGroup(company, groups) {
    if (!STANDARD_NOTICE_PAIRS.some(pair => pair.company === company)) return null;
    return (groups || await companyGroups()).find(group => group.company === company) || null;
}

/**
 * The groups for one message. Choosing the group and checking it have to use the same reading: Telegram may give
 * the group a new number in between, and the check would take the old number for a group of Park.
 * Undefined when the message needs no groups, null when they cannot be read, also at the second try.
 */
async function groupsForMessage(chatId, method) {
    if (!TEXT_METHODS.test(method) || isPersonalChat(chatId)) return undefined;
    return await readCompanyGroups() || readCompanyGroups();
}

// A standard notice meant for a group goes to the own group of the company, when there is one.
async function ownNoticeGroup({ company, chatId, method, standardNotice, groups }) {
    if (groups === null || standardNotice !== true || !/^send/.test(method) || isPersonalChat(chatId)) return null;
    return companyGroup(company, groups);
}

function groupError(message) {
    return Object.assign(new Error(message), { statusCode: 400 });
}

/** Saves the group of a company, or forgets it when `value` is null. The bot has to be able to write there. */
async function setCompanyGroup(db, company, value) {
    if (!STANDARD_NOTICE_PAIRS.some(pair => pair.company === company)) throw groupError('Невідома компанія');
    const target = value === null ? null : parseTelegramAddress(value);
    if (value !== null) {
        if (!target || !(await listTelegramDirectory(db)).some(item => item.key === value)) {
            throw groupError('Оберіть групу та тему зі списку Telegram');
        }
        const { rowCount } = await db.query("SELECT 1 FROM afisha_announcement_recipients WHERE config->>'platform' = 'telegram' AND config->>'chatId' = $1 LIMIT 1", [target.chatId]);
        if (rowCount || await isParkGroup(target.chatId)) throw groupError('Це група Парку. Оберіть окрему групу компанії.');
        if ((await companyGroups()).some(group => group.company !== company && group.chatId === target.chatId)) {
            throw groupError('Цю групу вже вибрано для іншої компанії.');
        }
        if (!isTelegramWorkOn()) throw groupError(TELEGRAM_OFF_ERROR);
        const result = await require('./telegram').telegramRequest('sendMessage', {
            chat_id: target.chatId, ...(target.threadId ? { message_thread_id: target.threadId } : {}),
            text: `Сюди приходитимуть сповіщення CRM: ${BUSINESS_CONTEXTS[company].label}.`
        }, { company: await chatOwner(target.chatId, null) }).catch(() => null);
        if (result?.parameters?.migrate_to_chat_id) {
            throw groupError('Telegram змінив номер цієї групи. Напишіть у ній /menu, відкрийте налаштування знову й виберіть її ще раз.');
        }
        if (!result?.ok) throw groupError('Бот не може писати в цю групу. Перевірте, чи його додано, і спробуйте ще раз.');
    }
    await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [companyGroupKey(company), value || '']);
    return target;
}

/** The group of a company got a new number from Telegram. False when it is not such a group or the number is taken. */
async function moveCompanyGroup(oldChatId, newChatId, company) {
    const target = parseTelegramAddress(`${newChatId}:`);
    const groups = await readCompanyGroups() || [];
    const moved = groups.find(group => group.chatId === String(oldChatId).trim());
    if (!target) return false;
    // Another message of the same company saved the number a moment ago.
    if (!moved) return groups.some(group => group.company === company && group.chatId === target.chatId);
    if (await isParkGroup(target.chatId) || groups.some(group => group !== moved && group.chatId === target.chatId)) {
        log.warn('The new number of the group belongs to another company', { company: moved.company });
        return false;
    }
    try {
        await pool.query(`INSERT INTO telegram_known_chats (chat_id, title, type, updated_at)
            SELECT $2::bigint, title, 'supergroup', NOW() FROM telegram_known_chats WHERE chat_id = $1::bigint ON CONFLICT (chat_id) DO NOTHING`,
        [moved.chatId, target.chatId]);
        await pool.query('UPDATE settings SET value = $2 WHERE key = $1', [companyGroupKey(moved.company), telegramAddressKey(target.chatId, null)]);
    } catch (err) {
        log.error('The new number of the group was not saved', { company: moved.company, code: err.code });
        return false;
    }
    log.info('The group of a company got a new number', { company: moved.company });
    return true;
}

async function listCompanyGroups() {
    // A buyer's separate copy has one company.
    if (isSeparateCopy()) return [];
    const groups = await companyGroups();
    return STANDARD_NOTICE_PAIRS.map(({ company }) => {
        const group = groups.find(item => item.company === company);
        return { company, label: BUSINESS_CONTEXTS[company].label, target: group ? telegramAddressKey(group.chatId, group.threadId) : null };
    });
}

// The bot of Park is added to groups of Park and to the chosen groups of the companies.
// A company with an own bot owns the other groups of that bot.
async function chatOwner(chatId, botCompany, groups) {
    if (isPersonalChat(chatId)) return null;
    const own = (groups || await companyGroups()).find(group => group.chatId === String(chatId).trim());
    if (own) return own.company;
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

// Nobody knows whose the group is. Only a notice of Park goes on; the sender may try the others again later.
function refusalWithoutGroups(company) {
    log.error('Message was not sent: the groups of the companies are not available', { company: company || 'not named' });
    return { ok: false, error_code: 503, reason: 'other_company', retryable: true, description: 'The company of the recipient is not known' };
}

/**
 * Null when the message may go, otherwise the answer for the sender.
 * `recipientCompany` names the owner of a personal recipient, for example of a contractor.
 * `standardNotice` marks a notice of the CRM itself, see STANDARD_NOTICE_PAIRS.
 * `groups` is the reading the group was chosen from, see groupsForMessage.
 */
async function refuseOtherCompany({ company, chatId, method = 'sendMessage', botCompany = null, recipientCompany = null, standardNotice = false, groups }) {
    if (!TEXT_METHODS.test(method)) return null;
    if (groups === undefined && !recipientCompany) groups = await groupsForMessage(chatId, method);
    if (groups === null && !recipientCompany) {
        if (company !== DEFAULT_BUSINESS_CONTEXT) return refusalWithoutGroups(company);
        groups = [];
    }
    const owner = recipientCompany || await chatOwner(chatId, botCompany, groups);
    if (!owner || owner === company) return null;
    const allowed = standardNotice === true && !recipientCompany && sendsStandardNotices(company, owner) && !(await companyGroup(company, groups));
    return allowed ? null : refusal(company);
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
    DEFAULT_BUSINESS_CONTEXT, PARK_GROUP_SETTINGS, STANDARD_NOTICE_PAIRS, companyGroup, groupsForMessage, listCompanyGroups, moveCompanyGroup, ownNoticeGroup, setCompanyGroup, isParkGroup, isParkRule, isPersonalChat, refuseOtherCompany,
    ruleActionWritesToPark, ruleWritesToPark, sendsStandardNotices
};
