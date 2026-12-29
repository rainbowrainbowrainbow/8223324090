'use strict';

const ROUTES = Object.freeze({
    approval: 'telegram_directory_approval',
    digest: 'telegram_directory_digest',
    reminder: 'telegram_directory_reminder',
    certificateBatch: 'telegram_directory_certificate_batch'
});

function parseTelegramAddress(value) {
    const data = typeof value === 'string' && /^(-[1-9]\d{0,15}):([1-9]\d{0,15})?$/.exec(value);
    if (!data || !Number.isSafeInteger(Number(data[1])) || (data[2] && !Number.isSafeInteger(Number(data[2])))) return null;
    return { chatId: data[1], threadId: data[2] ? Number(data[2]) : null };
}

function telegramAddressKey(chatId, threadId) {
    return String(chatId) + ':' + (threadId ?? '');
}

async function getTelegramRoute(db, feature) {
    if (!Object.hasOwn(ROUTES, feature)) throw Error('Unknown Telegram route');
    const { rows: [row] } = await db.query('SELECT value FROM settings WHERE key = $1', [ROUTES[feature]]);
    const target = parseTelegramAddress(row?.value);
    return target ? { ...target, source: 'telegram_directory' } : null;
}

async function getLegacyCertificateBatchChatId(db) {
    try {
        const { rows: [row] } = await db.query('SELECT value FROM settings WHERE key = $1', ['cert_director_chat_id']);
        return row?.value || null;
    } catch {
        return null;
    }
}

async function listTelegramDirectory(db) {
    const { rows } = await db.query(`SELECT c.chat_id::text AS "chatId", c.title AS "chatTitle",
        t.thread_id::text AS "threadId", t.title AS "threadTitle"
        FROM telegram_known_chats c LEFT JOIN LATERAL (
            SELECT NULL::bigint AS thread_id, NULL::text AS title
            UNION ALL SELECT tt.thread_id, tt.title FROM telegram_known_threads tt WHERE tt.chat_id = c.chat_id
        ) t ON true
        WHERE c.type IN ('group', 'supergroup') ORDER BY c.title, c.chat_id, t.thread_id NULLS FIRST`);
    return rows.map(row => ({ ...row, key: telegramAddressKey(row.chatId, row.threadId) }));
}

// A group chosen for another company (services/outgoingCompany.js) takes nothing from Park.
async function refuseCompanyGroup(db, chatId) {
    const { rowCount } = await db.query(
        "SELECT 1 FROM settings WHERE starts_with(key, 'telegram_directory_company_') AND split_part(value, ':', 1) = $1", [String(chatId)]);
    if (rowCount) throw Object.assign(Error('Цю групу вибрано для іншої компанії.'), { statusCode: 400 });
}

async function setTelegramRoute(db, feature, value) {
    if (!Object.hasOwn(ROUTES, feature)) throw Object.assign(Error('Невідома функція Telegram'), { statusCode: 400 });
    if (value === null) {
        await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
            [ROUTES[feature], '']);
        return null;
    }
    const target = parseTelegramAddress(value);
    if (!target || !(await listTelegramDirectory(db)).some(item => item.key === value)) {
        throw Object.assign(Error('Оберіть групу та тему зі списку Telegram'), { statusCode: 400 });
    }
    await refuseCompanyGroup(db, target.chatId);
    await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [ROUTES[feature], value]);
    return { ...target, source: 'telegram_directory' };
}

module.exports = { parseTelegramAddress, listTelegramDirectory, getTelegramRoute, getLegacyCertificateBatchChatId, setTelegramRoute, refuseCompanyGroup, telegramAddressKey };
