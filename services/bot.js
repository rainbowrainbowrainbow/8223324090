/**
 * services/bot.js — Clawd Bot command handlers (v11.1)
 *
 * Telegram bot commands for park management:
 *   /menu     — show command menu
 *   /today    — today's bookings summary
 *   /tomorrow — tomorrow's bookings summary
 *   /programs — list active programs by category
 *   /price <code> <new_price> — update product price
 *   /find <query> — search products by name/code
 *   /stats    — monthly statistics
 *   /cert <code> — verify certificate
 *   /tasks    — my tasks for today
 *   /done <id> — complete a task
 *   /alltasks — all team tasks for today
 *   /streak   — current streak info
 */
const { pool } = require('../db');
const { taskPeriodEndSql, taskPeriodStartSql } = require('./taskAutomationPolicy');

// A task belongs to a day when that is its date or a day inside its period.
function botTaskOnDaySql(param) {
    return `(t.date = ${param}::text OR (${param}::text)::date BETWEEN (${taskPeriodStartSql('t')}) AND (${taskPeriodEndSql('t')}))`;
}
const { sendTelegramMessage, telegramRequest } = require('./telegram');
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { loadTelegramWorkAccess } = require('./telegramWorkAccess');
const { managedTelegramLinkSql } = require('./telegramCrmIdentity');
const { appendTaskBusinessScopeSql } = require('./taskBusinessScope');
const { buildTaskVisibilityScope, canChangeTaskStatus } = require('./taskPolicy');
const { createLogger } = require('../utils/logger');
const { getVisibleBookingScope } = require('./bookingVisibility');
const { buildCertificateCheckUrl, getCertificateEffectiveStatus } = require('./certificates');
const { BUSINESS_CERTIFICATE_FILTER } = require('./certificateQa');
const { notRoundTestSql } = require('./locationRoundTestMode');
const {
    pushDefaultTimelineBusinessContext,
    timelineBusinessContextJoinSql
} = require('./timelineBusinessScope');

const log = createLogger('ClawdBot');

/**
 * Resolve real actor name from Telegram username/chatId.
 * Checks users table first, then staff table, falls back to fromName or 'telegram'.
 */
async function resolveActorName(fromUsername, fromChatId, fromName) {
    if (fromUsername) {
        const userRes = await pool.query(
            'SELECT username FROM users WHERE telegram_username = $1 OR telegram_chat_id = $2 LIMIT 1',
            [fromUsername, fromChatId]
        );
        if (userRes.rows.length > 0) return userRes.rows[0].username;

        const staffRes = await pool.query(
            'SELECT name FROM staff WHERE telegram_username = $1 LIMIT 1',
            [fromUsername]
        );
        if (staffRes.rows.length > 0) return staffRes.rows[0].name;
    }
    return fromName || 'telegram';
}

// A linked person keeps the rights of the CRM account. In the Park group a person without
// an account is matched to the staff list and sees only the own events.
async function resolveTelegramBookingActor(access, fromUsername) {
    if (access.parkUser) return access.parkUser;
    if (fromUsername) {
        const staffRes = await pool.query(
            'SELECT id, name FROM staff WHERE telegram_username = $1 LIMIT 1',
            [fromUsername]
        );
        if (staffRes.rows.length > 0) {
            return {
                username: staffRes.rows[0].name,
                name: staffRes.rows[0].name,
                role: 'animator',
                staffIds: [staffRes.rows[0].id]
            };
        }
    }

    return { username: fromUsername || 'telegram', role: 'telegram_unknown' };
}

const PARK_PRODUCTS_SQL = 'COALESCE(business_context, $1) = $1';

const CATEGORY_NAMES = {
    quest: 'Квести', animation: 'Анімація', show: 'Шоу',
    photo: 'Фото', masterclass: 'Майстер-класи', pinata: 'Піньяти', custom: 'Інше'
};

// Format price Ukrainian style
function fmtPrice(amount) {
    return Number(amount).toLocaleString('uk-UA') + ' ₴';
}

// /menu — show available commands
async function handleMenu(chatId, threadId) {
    const text = `🐾 <b>Clawd Bot — Парк Закревського Періоду</b>\n\n`
        + `Доступні команди:\n\n`
        + `📅 <b>Бронювання</b>\n`
        + `/today — бронювання на сьогодні\n`
        + `/tomorrow — бронювання на завтра\n\n`
        + `📋 <b>Каталог</b>\n`
        + `/programs — каталог програм\n`
        + `/find <запит> — пошук програми\n`
        + `/price <код> <ціна> — змінити ціну\n\n`
        + `🤖 <b>Tasker (Помічник)</b>\n`
        + `/tasks — мої задачі на сьогодні\n`
        + `/done <id> — завершити задачу\n`
        + `/alltasks — всі задачі команди\n`
        + `/streak — мій стрік\n\n`
        + `📊 <b>Інше</b>\n`
        + `/stats — статистика за місяць\n`
        + `/cert <код> — перевірити сертифікат\n`
        + `/menu — це меню`;

    return sendBotMessage(chatId, threadId, text);
}

// /cert or /start cert_CODE — verify certificate by code
async function handleCertVerify(chatId, threadId, code) {
    if (!code || code.trim().length < 3) {
        return sendBotMessage(chatId, threadId, '📄 Використання: /cert <код сертифікату>\nПриклад: /cert CERT-2026-00001');
    }

    const certCode = code.trim().toUpperCase();

    try {
        const result = await pool.query(
            `SELECT cert_code, status, valid_until FROM certificates WHERE cert_code = $1 AND ${BUSINESS_CERTIFICATE_FILTER}`,
            [certCode]
        );

        if (result.rows.length === 0) {
            return sendBotMessage(chatId, threadId,
                `❌ <b>Сертифікат не знайдено</b>\n\nКод: <code>${escapeHtml(certCode)}</code>\nМожливо, код введено невірно.`
            );
        }

        const cert = result.rows[0];
        const effectiveStatus = getCertificateEffectiveStatus(cert);
        const statusMap = {
            active: '🟢 Активний',
            used: '🔵 Використаний',
            expired: '🟠 Прострочений',
            revoked: '🔴 Скасований',
            blocked: '⚫ Заблокований'
        };

        const validDate = cert.valid_until instanceof Date
            ? cert.valid_until.toISOString().slice(0, 10)
            : String(cert.valid_until || '').slice(0, 10) || '—';
        let text = `📄 <b>Сертифікат ${escapeHtml(cert.cert_code)}</b>\n`;
        text += `${statusMap[effectiveStatus] || escapeHtml(effectiveStatus)}\n`;
        text += `⏳ Дійсний до: ${escapeHtml(validDate)} (Київ)\n\n`;
        text += 'Перевірка та використання доступні у CRM.';

        const configuredBaseUrl = process.env.PUBLIC_BASE_URL || process.env.CRM_PUBLIC_URL
            || process.env.APP_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '');
        if (configuredBaseUrl) {
            const origin = new URL(configuredBaseUrl);
            if (origin.protocol === 'https:' || (origin.protocol === 'http:' && origin.hostname === 'localhost')) {
                const checkUrl = buildCertificateCheckUrl(origin.origin, certCode);
                text += `\n<a href="${escapeHtml(checkUrl)}">Відкрити в CRM</a>`;
            }
        }
        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleCertVerify error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка перевірки сертифікату');
    }
}

// /today or /tomorrow — bookings summary for a date
async function handleDaySummary(chatId, threadId, date, label, actor = null, showRevenue = false) {
    try {
        const params = [date];
        const visibility = getVisibleBookingScope(actor, params, 'b');
        const businessScope = pushDefaultTimelineBusinessContext(params, 'b');
        const bookings = await pool.query(
            `SELECT b.*, l.name as line_name FROM bookings b
             LEFT JOIN lines_by_date l ON b.line_id = l.line_id AND b.date = l.date AND ${timelineBusinessContextJoinSql('b', 'l')}
             WHERE b.date = $1
               AND ${businessScope}
               ${visibility.sql}
             ORDER BY b.time`,
            params
        );

        if (bookings.rows.length === 0) {
            return sendBotMessage(chatId, threadId, `📅 <b>${label} (${date})</b>\n\nБронювань немає`);
        }

        const lineParams = [date];
        const lineScope = pushDefaultTimelineBusinessContext(lineParams);
        const lines = await pool.query(
            `SELECT name FROM lines_by_date WHERE date = $1 AND ${lineScope} ORDER BY line_id`,
            lineParams
        );

        let text = `📅 <b>${label} (${date})</b>\n`;
        text += `👥 Аніматори: ${lines.rows.map(l => l.name).join(', ') || 'не призначені'}\n`;
        text += `📊 Бронювань: ${bookings.rows.length}\n\n`;

        const confirmed = bookings.rows.filter(b => b.status !== 'preliminary');
        const preliminary = bookings.rows.filter(b => b.status === 'preliminary');

        if (confirmed.length > 0) {
            text += `✅ <b>Підтверджені (${confirmed.length}):</b>\n`;
            for (const b of confirmed) {
                text += `  ${b.time} ${b.label || b.program_code} — ${b.room}`;
                if (b.line_name) text += ` (${b.line_name})`;
                text += `\n`;
            }
        }

        if (preliminary.length > 0) {
            text += `\n⏳ <b>Попередні (${preliminary.length}):</b>\n`;
            for (const b of preliminary) {
                text += `  ${b.time} ${b.label || b.program_code} — ${b.room}`;
                if (b.line_name) text += ` (${b.line_name})`;
                text += `\n`;
            }
        }

        // Total revenue
        const total = bookings.rows.reduce((sum, b) => sum + (b.price || 0), 0);
        if (showRevenue && total > 0) {
            text += `\n💰 Загалом: ${fmtPrice(total)}`;
        }

        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleDaySummary error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завантаження бронювань');
    }
}

// /programs — list active programs grouped by category
async function handlePrograms(chatId, threadId) {
    try {
        const result = await pool.query(
            `SELECT * FROM products WHERE is_active = true AND ${PARK_PRODUCTS_SQL} ORDER BY category, sort_order LIMIT 500`,
            [DEFAULT_BUSINESS_CONTEXT]
        );

        if (result.rows.length === 0) {
            return sendBotMessage(chatId, threadId, '📋 Каталог порожній');
        }

        let text = `📋 <b>Каталог програм (${result.rows.length})</b>\n\n`;

        const byCategory = {};
        for (const p of result.rows) {
            if (!byCategory[p.category]) byCategory[p.category] = [];
            byCategory[p.category].push(p);
        }

        for (const [cat, products] of Object.entries(byCategory)) {
            text += `<b>${CATEGORY_NAMES[cat] || cat}</b>\n`;
            for (const p of products) {
                const priceStr = p.is_per_child ? `${fmtPrice(p.price)}/дит` : fmtPrice(p.price);
                const dur = p.duration > 0 ? ` ${p.duration}хв` : '';
                text += `  ${p.icon || ''} ${p.code} — ${p.name}${dur} (${priceStr})\n`;
            }
            text += '\n';
        }

        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handlePrograms error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завантаження каталогу');
    }
}

// /find <query> — search products
async function handleFind(chatId, threadId, query) {
    if (!query || query.trim().length < 2) {
        return sendBotMessage(chatId, threadId, '🔍 Використання: /find <назва або код>\nПриклад: /find квест');
    }

    try {
        const q = `%${query.trim().toLowerCase()}%`;
        const result = await pool.query(
            `SELECT * FROM products WHERE is_active = true AND ${PARK_PRODUCTS_SQL} AND (LOWER(name) LIKE $2 OR LOWER(code) LIKE $2 OR LOWER(label) LIKE $2) ORDER BY category, sort_order`,
            [DEFAULT_BUSINESS_CONTEXT, q]
        );

        if (result.rows.length === 0) {
            return sendBotMessage(chatId, threadId, `🔍 Нічого не знайдено за запитом "<b>${escapeHtml(query)}</b>"`);
        }

        let text = `🔍 Знайдено ${result.rows.length} програм:\n\n`;
        for (const p of result.rows) {
            const priceStr = p.is_per_child ? `${fmtPrice(p.price)}/дит` : fmtPrice(p.price);
            const dur = p.duration > 0 ? ` | ${p.duration}хв` : '';
            text += `${p.icon || ''} <b>${p.code}</b> — ${p.name}\n`;
            text += `   ${priceStr}${dur} | ${p.hosts} вед. | ${CATEGORY_NAMES[p.category] || p.category}\n\n`;
        }

        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleFind error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка пошуку');
    }
}

// /price <code> <new_price> — update product price
async function handlePrice(chatId, threadId, args, actor) {
    const parts = (args || '').trim().split(/\s+/);

    if (parts.length < 2) {
        return sendBotMessage(chatId, threadId, '💰 Використання: /price <код> <нова ціна>\nПриклад: /price КВ1 2500');
    }

    const code = parts[0];
    const newPrice = parseInt(parts[1]);

    if (isNaN(newPrice) || newPrice < 0) {
        return sendBotMessage(chatId, threadId, '❌ Ціна має бути невід\'ємним числом');
    }

    try {
        // Find product by code (case-insensitive)
        const result = await pool.query(
            `SELECT * FROM products WHERE ${PARK_PRODUCTS_SQL} AND LOWER(code) = LOWER($2) AND is_active = true`,
            [DEFAULT_BUSINESS_CONTEXT, code]
        );

        if (result.rows.length === 0) {
            return sendBotMessage(chatId, threadId, `❌ Програму з кодом "<b>${escapeHtml(code)}</b>" не знайдено`);
        }

        if (result.rows.length > 1) {
            // Multiple products with same code — ask to be more specific
            let text = `⚠️ Знайдено ${result.rows.length} програм з кодом "${escapeHtml(code)}":\n\n`;
            for (const p of result.rows) {
                text += `  ${p.icon || ''} ${p.label} — ${p.name} (${fmtPrice(p.price)})\n`;
            }
            text += `\nВкажіть мітку замість коду: /price ${result.rows[0].label} ${newPrice}`;
            return sendBotMessage(chatId, threadId, text);
        }

        const product = result.rows[0];
        const oldPrice = product.price;

        await pool.query(
            `UPDATE products SET price = $1, updated_at = NOW(), updated_by = $3 WHERE id = $2`,
            [newPrice, product.id, actor.username]
        );

        const text = `💰 <b>Ціну оновлено</b>\n\n`
            + `${product.icon || ''} ${product.code} — ${product.name}\n`
            + `Було: ${fmtPrice(oldPrice)}\n`
            + `Стало: <b>${fmtPrice(newPrice)}</b>`;

        log.info(`Price updated via bot: ${product.id} ${oldPrice} -> ${newPrice} by ${actor.username}`);
        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handlePrice error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка оновлення ціни');
    }
}

// /stats — monthly statistics
async function handleStats(chatId, threadId) {
    try {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const dateFrom = `${year}-${month}-01`;
        const dateTo = `${year}-${month}-31`;

        const params = [dateFrom, dateTo];
        const businessScope = pushDefaultTimelineBusinessContext(params);
        const result = await pool.query(
            `SELECT COUNT(*) as total,
                    COUNT(*) FILTER (WHERE status = 'confirmed') as confirmed,
                    COUNT(*) FILTER (WHERE status = 'preliminary') as preliminary,
                    SUM(price) as revenue
             FROM bookings WHERE date >= $1 AND date <= $2 AND ${businessScope}
               AND linked_to IS NULL AND status != 'cancelled'`,
            params
        );

        const row = result.rows[0];
        const months = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
            'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];

        let text = `📊 <b>Статистика за ${months[now.getMonth()]} ${year}</b>\n\n`;
        text += `📌 Бронювань: ${row.total}\n`;
        text += `  ✅ Підтверджених: ${row.confirmed}\n`;
        text += `  ⏳ Попередніх: ${row.preliminary}\n`;
        text += `💰 Дохід: ${fmtPrice(row.revenue || 0)}`;

        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleStats error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завантаження статистики');
    }
}

// An answer in a group is read by everybody there: only shared work tasks.
const GROUP_TASKS_SQL = "AND t.visibility = 'team' AND t.task_mode = 'work'";

// v10.0: /tasks — show my tasks for today
async function handleTasks(chatId, threadId, access) {
    try {
        const today = formatDate(getKyivNow());
        const params = [today];
        const mine = access.account
            ? `AND t.assigned_to = $${params.push(access.account.username)} AND (${botTaskOnDaySql('$1')} OR t.date IS NULL)`
            : `AND ${botTaskOnDaySql('$1')}`;
        const shared = access.personal ? '' : `${GROUP_TASKS_SQL} ${appendTaskBusinessScopeSql(params, DEFAULT_BUSINESS_CONTEXT, 't')}`;
        const tasks = await pool.query(
            `SELECT * FROM tasks t WHERE ${notRoundTestSql('t')} ${mine} ${shared}
             AND COALESCE(t.status, 'todo') NOT IN ('done', 'cancelled', 'archived')
             ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 WHEN 'low' THEN 2 END, t.created_at
             LIMIT 200`,
            params
        );

        if (tasks.rows.length === 0) {
            return sendBotMessage(chatId, threadId, `🤖 <b>Задачі на сьогодні</b>\n\n✅ Немає відкритих задач. Все чисто!`);
        }

        let text = `🤖 <b>Задачі на сьогодні (${today})</b>\n`;
        text += `📋 Відкритих: ${tasks.rows.length}\n\n`;

        const priorityIcon = { high: '🔴', normal: '', low: '🔵' };
        const statusIcon = { todo: '⬜', in_progress: '🔄' };
        const typeIcon = { human: '👤', bot: '🤖' };

        for (let i = 0; i < tasks.rows.length; i++) {
            const t = tasks.rows[i];
            const isLast = i === tasks.rows.length - 1;
            const prefix = isLast ? '└' : '├';
            const pIcon = priorityIcon[t.priority] || '';
            const sIcon = statusIcon[t.status] || '?';
            const tIcon = typeIcon[t.task_type] || '';

            text += `${prefix} ${sIcon}${pIcon}${tIcon} <b>#${t.id}</b> ${escapeHtml(t.title)}`;
            if (t.deadline) {
                const dl = new Date(t.deadline);
                text += ` ⏰${dl.toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' })}`;
            }
            text += '\n';
        }

        text += `\n💡 /done <id> — завершити задачу`;
        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleTasks error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завантаження задач');
    }
}

// v10.0: /done <id> — complete a task
async function handleDone(chatId, threadId, args, user) {
    const taskId = parseInt((args || '').trim());
    if (!taskId || isNaN(taskId)) {
        return sendBotMessage(chatId, threadId, '📋 Використання: /done <номер задачі>\nПриклад: /done 42');
    }

    try {
        const { updateTaskStatus } = require('./taskEngine');
        const { getVisibleTask } = require('./taskExecution');

        const visible = await getVisibleTask(taskId, user, { businessContext: DEFAULT_BUSINESS_CONTEXT });
        if (!canChangeTaskStatus(user, visible)) return sendBotMessage(chatId, threadId, REFUSAL.rights);

        const task = await updateTaskStatus(taskId, 'done', user.username, {
            actorUserId: user.id, actor: user, sourceSurface: 'telegram_bot_done'
        });

        const text = `✅ <b>Задачу завершено</b>\n\n`
            + `📋 #${task.id} ${escapeHtml(task.title)}\n`
            + `👤 Виконав: ${escapeHtml(user.username)}\n`
            + `\n🤖 Помічник зафіксував`;

        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        if (err.message === 'Task not found' || err.statusCode === 404) {
            return sendBotMessage(chatId, threadId, `❌ Задачу #${taskId} не знайдено`);
        }
        log.error('handleDone error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завершення задачі');
    }
}

// v10.0: /alltasks — all team tasks for today
async function handleAllTasks(chatId, threadId, access) {
    try {
        const today = formatDate(getKyivNow());
        const params = [today];
        const allowed = [
            appendTaskBusinessScopeSql(params, DEFAULT_BUSINESS_CONTEXT, 't'),
            access.parkUser ? buildTaskVisibilityScope(access.parkUser, params, 't') : '',
            access.personal ? '' : GROUP_TASKS_SQL
        ].join(' ');
        const tasks = await pool.query(
            `SELECT * FROM tasks t WHERE ${notRoundTestSql('t')} AND (${botTaskOnDaySql('$1')} OR t.date IS NULL) ${allowed}
             AND COALESCE(t.status, 'todo') NOT IN ('done', 'cancelled', 'archived')
             ORDER BY CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 WHEN 'low' THEN 2 END,
                      t.assigned_to NULLS LAST, t.created_at
             LIMIT 200`,
            params
        );

        if (tasks.rows.length === 0) {
            return sendBotMessage(chatId, threadId, `🤖 <b>Задачі команди (${today})</b>\n\n✅ Усі задачі виконані!`);
        }

        let text = `🤖 <b>Задачі команди (${today})</b>\n`;
        text += `📋 Відкритих: ${tasks.rows.length}\n\n`;

        const priorityIcon = { high: '🔴', normal: '', low: '🔵' };
        const statusIcon = { todo: '⬜', in_progress: '🔄' };

        // Group by assignee
        const groups = {};
        for (const t of tasks.rows) {
            const key = t.assigned_to || 'Не призначено';
            if (!groups[key]) groups[key] = [];
            groups[key].push(t);
        }

        for (const [assignee, assigneeTasks] of Object.entries(groups)) {
            text += `👤 <b>${escapeHtml(assignee)}</b> (${assigneeTasks.length})\n`;
            for (let i = 0; i < assigneeTasks.length; i++) {
                const t = assigneeTasks[i];
                const isLast = i === assigneeTasks.length - 1;
                const prefix = isLast ? '  └' : '  ├';
                const pIcon = priorityIcon[t.priority] || '';
                const sIcon = statusIcon[t.status] || '?';
                text += `${prefix} ${sIcon}${pIcon} <b>#${t.id}</b> ${escapeHtml(t.title)}\n`;
            }
            text += '\n';
        }

        text += `💡 /done <id> — завершити задачу`;
        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleAllTasks error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завантаження задач');
    }
}

// v11.1: /streak — current streak info
async function handleStreak(chatId, threadId, account) {
    try {
        const myUsername = account.username;

        const streakResult = await pool.query(
            'SELECT current_streak, longest_streak, last_active_date FROM user_streaks WHERE username = $1',
            [myUsername]
        );

        if (streakResult.rows.length === 0 || !streakResult.rows[0].current_streak) {
            return sendBotMessage(chatId, threadId,
                `🔥 <b>Стрік: ${myUsername}</b>\n\nПоки 0 днів. Заходь щодня — Помічник рахує!`);
        }

        const s = streakResult.rows[0];
        let text = `🔥 <b>Стрік: ${escapeHtml(myUsername)}</b>\n\n`;
        text += `📅 Поточний: <b>${s.current_streak}</b> днів\n`;
        text += `🏆 Найдовший: <b>${s.longest_streak}</b> днів\n`;
        if (s.last_active_date) text += `⏰ Останній вхід: ${s.last_active_date}\n`;

        if (s.current_streak >= 30) text += `\n🌟 Легенда! Місяць без перерви!`;
        else if (s.current_streak >= 14) text += `\n💪 Два тижні поспіль — красунчик!`;
        else if (s.current_streak >= 7) text += `\n🔥 Тижневий стрік — тримай так!`;
        else if (s.current_streak >= 3) text += `\n👍 Добрий початок, не зупиняйся!`;

        text += `\n\n🤖 Помічник рахує все`;
        return sendBotMessage(chatId, threadId, text);
    } catch (err) {
        log.error('handleStreak error', err);
        return sendBotMessage(chatId, threadId, '❌ Помилка завантаження стріку');
    }
}

// v11.1: /start — personal greeting for private chats
async function handleStart(chatId, threadId, fromUsername, senderId) {
    // Register chat_id for personal notifications
    const personal = Number(chatId) > 0;
    if (personal && fromUsername) {
        try {
            await pool.query(
                `UPDATE users SET telegram_chat_id = $1 WHERE telegram_username = $2 AND telegram_chat_id IS NULL
                   AND NOT ${managedTelegramLinkSql('users.id')}`,
                [chatId, fromUsername]
            );
        } catch (e) { /* ignore */ }
    }

    const { account } = await loadTelegramWorkAccess({ chatId, senderId, username: fromUsername });
    const name = fromUsername ? `@${fromUsername}` : 'друже';
    const text = `🤖 <b>Привіт, ${escapeHtml(name)}!</b>\n\n`
        + `Я Помічник — бот Парку Закревського Періоду.\n`
        + (account && personal ? `Тепер ти будеш отримувати персональні сповіщення прямо сюди.\n\n✅ Акаунт з'єднано\n\n` : '\n')
        + `Напиши /menu щоб побачити всі команди.`;

    return sendBotMessage(chatId, threadId, text);
}

// v11.1: Register bot commands in Telegram menu
async function registerBotCommands() {
    try {
        const commands = [
            { command: 'today', description: 'Бронювання на сьогодні' },
            { command: 'tomorrow', description: 'Бронювання на завтра' },
            { command: 'tasks', description: 'Мої задачі на сьогодні' },
            { command: 'done', description: 'Завершити задачу (+ номер)' },
            { command: 'alltasks', description: 'Задачі всієї команди' },
            { command: 'streak', description: 'Мій стрік' },
            { command: 'programs', description: 'Каталог програм' },
            { command: 'find', description: 'Пошук програми' },
            { command: 'stats', description: 'Статистика за місяць' },
            { command: 'cert', description: 'Перевірити сертифікат' },
            { command: 'menu', description: 'Всі команди' },
        ];

        const result = await telegramRequest('setMyCommands', { commands });
        if (result && result.ok) {
            log.info(`Bot menu registered: ${commands.length} commands`);
        } else {
            log.warn('setMyCommands failed', result);
        }
        return result;
    } catch (err) {
        log.error('registerBotCommands error', err);
        return null;
    }
}

// Helper: send message respecting thread
async function sendBotMessage(chatId, threadId, text) {
    const payload = {
        chat_id: chatId,
        text: text,
        parse_mode: 'HTML',
        disable_notification: true
    };
    if (threadId) payload.message_thread_id = threadId;
    return telegramRequest('sendMessage', payload, { company: DEFAULT_BUSINESS_CONTEXT });
}

// Helper: escape HTML for Telegram
function escapeHtml(str) {
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Get current date in Kyiv timezone
function getKyivNow() {
    return new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Kyiv' }));
}

// Format date as YYYY-MM-DD
function formatDate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

const REFUSAL = {
    linked: '🔒 Ця команда лише для працівників із під\'єднаним акаунтом CRM. Під\'єднати Telegram можна у своєму профілі CRM.',
    park: '🔒 Ця команда доступна лише людям ПАРКУ.',
    rights: '🔒 У вашому акаунті CRM немає такого права.'
};

// What a work command needs. `own` shows only the records of the person, `read` is open to the
// Park group and to people of Park, `account` needs a linked person of Park, `action` a CRM right.
const WORK_COMMANDS = {
    '/tasks': { own: true },
    '/streak': { own: true, account: true },
    '/today': {}, '/tomorrow': {}, '/programs': {}, '/find': {}, '/alltasks': {},
    '/done': { account: true },
    '/stats': { account: true, action: 'view_revenue' },
    '/price': { account: true, action: 'products.manage' }
};

function refusalFor(rule, access) {
    if (!access.personal && !access.parkGroup) return REFUSAL.linked;
    if (access.known && !access.account) return REFUSAL.linked;
    if (rule.own && access.account) return null;
    if (access.account && !access.parkUser) return REFUSAL.park;
    if (rule.account ? !access.parkUser : !access.reads) return REFUSAL.linked;
    if (rule.action && !access.can(rule.action)) return REFUSAL.rights;
    return null;
}

/**
 * Main command router — called from webhook handler
 * @param {string|null} fromUsername — Telegram username of the sender
 * @param {string|number|null} senderId — permanent Telegram number of the sender
 */
async function handleBotCommand(chatId, threadId, text, fromUsername, senderId = null) {
    const trimmed = text.trim();
    const command = trimmed.split(/\s+/)[0].toLowerCase().replace(/@.*$/, ''); // remove @botname
    const args = trimmed.slice(command.length).trim();

    log.info(`Bot command: ${command} from chat ${chatId} (user: ${fromUsername || '?'})`);

    const rule = Object.hasOwn(WORK_COMMANDS, command) ? WORK_COMMANDS[command] : null;
    let access = null;
    if (rule) {
        try {
            access = await loadTelegramWorkAccess({ chatId, senderId, username: fromUsername });
        } catch (err) {
            log.error('Bot access check failed', err);
            return sendBotMessage(chatId, threadId, '❌ Не вдалося перевірити доступ. Спробуйте ще раз.');
        }
        const refusal = refusalFor(rule, access);
        if (refusal) return sendBotMessage(chatId, threadId, refusal);
    }

    switch (command) {
        case '/menu':
        case '/help':
            return handleMenu(chatId, threadId);

        case '/start':
            // Deep link: /start cert_CERT-2026-00001
            if (args && args.startsWith('cert_')) {
                return handleCertVerify(chatId, threadId, args.slice(5));
            }
            return handleStart(chatId, threadId, fromUsername, senderId);

        case '/today':
            return handleDaySummary(
                chatId,
                threadId,
                formatDate(getKyivNow()),
                'Сьогодні',
                await resolveTelegramBookingActor(access, fromUsername),
                access.can('view_revenue')
            );

        case '/tomorrow': {
            const tomorrow = getKyivNow();
            tomorrow.setDate(tomorrow.getDate() + 1);
            return handleDaySummary(
                chatId,
                threadId,
                formatDate(tomorrow),
                'Завтра',
                await resolveTelegramBookingActor(access, fromUsername),
                access.can('view_revenue')
            );
        }

        case '/programs':
            return handlePrograms(chatId, threadId);

        case '/find':
            return handleFind(chatId, threadId, args);

        case '/price':
            return handlePrice(chatId, threadId, args, access.parkUser);

        case '/stats':
            return handleStats(chatId, threadId);

        case '/cert':
            return handleCertVerify(chatId, threadId, args);

        case '/tasks':
            return handleTasks(chatId, threadId, access);

        case '/done':
            return handleDone(chatId, threadId, args, access.parkUser);

        case '/alltasks':
            return handleAllTasks(chatId, threadId, access);

        case '/streak':
            return handleStreak(chatId, threadId, access.account);

        default:
            return null; // Not a known command — ignore
    }
}

module.exports = { handleBotCommand, registerBotCommands, resolveActorName };
